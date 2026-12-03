#!/usr/bin/env python3
"""
Local Android Developer Network Capture Engine for ADB Control Pro.
Supports:
  - Standard HTTP Proxy (GET http://...) & HTTPS CONNECT
  - Transparent HTTP (Host header) & Transparent HTTPS (TLS ClientHello SNI)
    for Root per-app `iptables REDIRECT --uid-owner` isolation
  - Persistent Dev CA certificate & fast cached per-domain leaf certs (cryptography)
  - Optional HTTPS decryption or zero-cert Tunnel/SNI-only passthrough mode
  - Thread-safe ring buffer with incremental polling and cURL export
"""

from __future__ import annotations

import datetime
import gzip
import hashlib
import ipaddress
import os
import re
import select
import shlex
import socket
import ssl
import threading
import time
import urllib.parse
import zlib
from collections import deque
from typing import Dict, List, Optional, Tuple

try:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    HAS_CRYPTO = True
except ImportError:
    HAS_CRYPTO = False


MAX_BODY_PREVIEW_BYTES = 256 * 1024
MAX_CAPTURE_ITEMS = 500
STREAM_THRESHOLD_BYTES = 4 * 1024 * 1024  # Stream bodies > 4 MB directly to avoid RAM spikes


def _safe_filename(host: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", host)[:100] or "host"


def parse_tls_sni(data: bytes) -> Optional[str]:
    """Extracts the Server Name Indication (SNI) hostname from a raw TLS ClientHello packet."""
    try:
        if len(data) < 43 or data[0] != 0x16:
            return None
        # TLS Record header: 5 bytes; Handshake header: 1 byte type + 3 bytes len
        if data[5] != 0x01:  # ClientHello
            return None
        pos = 9  # Start of ClientHello body (2 bytes version + 32 bytes random)
        pos += 34
        if pos >= len(data):
            return None
        # Session ID
        sid_len = data[pos]
        pos += 1 + sid_len
        if pos + 2 > len(data):
            return None
        # Cipher Suites
        cs_len = int.from_bytes(data[pos : pos + 2], "big")
        pos += 2 + cs_len
        if pos + 1 > len(data):
            return None
        # Compression Methods
        comp_len = data[pos]
        pos += 1 + comp_len
        if pos + 2 > len(data):
            return None
        # Extensions
        ext_total = int.from_bytes(data[pos : pos + 2], "big")
        pos += 2
        end = min(len(data), pos + ext_total)
        while pos + 4 <= end:
            ext_type = int.from_bytes(data[pos : pos + 2], "big")
            ext_len = int.from_bytes(data[pos + 2 : pos + 4], "big")
            pos += 4
            if ext_type == 0x0000 and pos + 5 <= end:
                # Server Name List
                name_type = data[pos + 2]
                name_len = int.from_bytes(data[pos + 3 : pos + 5], "big")
                if name_type == 0x00 and pos + 5 + name_len <= end:
                    return data[pos + 5 : pos + 5 + name_len].decode("ascii", errors="ignore").strip()
            pos += ext_len
    except Exception:
        return None
    return None


class DevCertificateAuthority:
    """Manages persistent local Root CA and fast cached per-host TLS leaf certificates."""

    def __init__(self, ca_dir: str):
        self.ca_dir = os.path.abspath(ca_dir)
        self.hosts_dir = os.path.join(self.ca_dir, "hosts")
        self.ca_cert_path = os.path.join(self.ca_dir, "adb_control_pro_ca.crt")
        self.ca_key_path = os.path.join(self.ca_dir, "adb_control_pro_ca.key")
        self.leaf_key_path = os.path.join(self.ca_dir, "leaf_shared.key")
        self._lock = threading.Lock()
        self._ca_cert = None
        self._ca_key = None
        self._leaf_key = None
        self._ctx_cache: Dict[str, ssl.SSLContext] = {}

    def ensure_ca(self) -> dict:
        if not HAS_CRYPTO:
            raise RuntimeError("'cryptography' প্যাকেজ ইনস্টল করা নেই। HTTPS ডিক্রিপশনের জন্য এটি প্রয়োজন।")
        with self._lock:
            os.makedirs(self.hosts_dir, exist_ok=True)
            if os.path.exists(self.ca_cert_path) and os.path.exists(self.ca_key_path):
                with open(self.ca_cert_path, "rb") as f:
                    self._ca_cert = x509.load_pem_x509_certificate(f.read())
                with open(self.ca_key_path, "rb") as f:
                    self._ca_key = serialization.load_pem_private_key(f.read(), password=None)
            else:
                self._ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
                subject = issuer = x509.Name(
                    [
                        x509.NameAttribute(NameOID.COMMON_NAME, "ADB Control Pro Dev CA"),
                        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "ADB Control Pro"),
                        x509.NameAttribute(NameOID.ORGANIZATIONAL_UNIT_NAME, "Local Debug Proxy"),
                    ]
                )
                now = datetime.datetime.now(datetime.timezone.utc)
                self._ca_cert = (
                    x509.CertificateBuilder()
                    .subject_name(subject)
                    .issuer_name(issuer)
                    .public_key(self._ca_key.public_key())
                    .serial_number(x509.random_serial_number())
                    .not_valid_before(now - datetime.timedelta(days=1))
                    .not_valid_after(now + datetime.timedelta(days=3650))
                    .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
                    .add_extension(
                        x509.KeyUsage(
                            digital_signature=True,
                            content_commitment=False,
                            key_encipherment=False,
                            data_encipherment=False,
                            key_agreement=False,
                            key_cert_sign=True,
                            crl_sign=True,
                            encipher_only=False,
                            decipher_only=False,
                        ),
                        critical=True,
                    )
                    .add_extension(
                        x509.SubjectKeyIdentifier.from_public_key(self._ca_key.public_key()),
                        critical=False,
                    )
                    .add_extension(
                        x509.AuthorityKeyIdentifier.from_issuer_public_key(self._ca_key.public_key()),
                        critical=False,
                    )
                    .sign(self._ca_key, hashes.SHA256())
                )
                with open(self.ca_cert_path, "wb") as f:
                    f.write(self._ca_cert.public_bytes(serialization.Encoding.PEM))
                with open(self.ca_key_path, "wb") as f:
                    f.write(
                        self._ca_key.private_bytes(
                            encoding=serialization.Encoding.PEM,
                            format=serialization.PrivateFormat.TraditionalOpenSSL,
                            encryption_algorithm=serialization.NoEncryption(),
                        )
                    )
                # Clear stale host certs when CA is freshly created
                self._ctx_cache.clear()
                for fn in os.listdir(self.hosts_dir):
                    try:
                        os.remove(os.path.join(self.hosts_dir, fn))
                    except OSError:
                        pass

            # Shared fast leaf RSA key
            if os.path.exists(self.leaf_key_path):
                with open(self.leaf_key_path, "rb") as f:
                    self._leaf_key = serialization.load_pem_private_key(f.read(), password=None)
            else:
                self._leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
                with open(self.leaf_key_path, "wb") as f:
                    f.write(
                        self._leaf_key.private_bytes(
                            encoding=serialization.Encoding.PEM,
                            format=serialization.PrivateFormat.TraditionalOpenSSL,
                            encryption_algorithm=serialization.NoEncryption(),
                        )
                    )

            android_hash = self.android_subject_hash_old()
            android_cert_path = os.path.join(self.ca_dir, f"{android_hash}.0")
            if not os.path.exists(android_cert_path):
                with open(android_cert_path, "wb") as f:
                    f.write(self._ca_cert.public_bytes(serialization.Encoding.PEM))

            return {
                "ca_cert_path": self.ca_cert_path,
                "android_hash": android_hash,
                "android_filename": f"{android_hash}.0",
                "android_cert_path": android_cert_path,
                "subject": "ADB Control Pro Dev CA",
            }

    def android_subject_hash_old(self) -> str:
        """Computes OpenSSL X509_NAME_hash_old (MD5 of DER subject, first 4 bytes LE hex)."""
        if self._ca_cert is None:
            self.ensure_ca()
        der = self._ca_cert.subject.public_bytes()
        digest = hashlib.md5(der).digest()[:4]
        val = int.from_bytes(digest, "little")
        return f"{val:08x}"

    def get_server_ssl_context(self, hostname: str) -> ssl.SSLContext:
        clean_host = (hostname or "localhost").strip().strip("[]").lower()
        with self._lock:
            cached = self._ctx_cache.get(clean_host)
            if cached is not None:
                return cached

        if self._ca_cert is None or self._ca_key is None or self._leaf_key is None:
            self.ensure_ca()

        with self._lock:
            cached = self._ctx_cache.get(clean_host)
            if cached is not None:
                return cached

            cert_file = os.path.join(self.hosts_dir, f"{_safe_filename(clean_host)}.crt")
            need_gen = True
            if os.path.exists(cert_file):
                try:
                    with open(cert_file, "rb") as f:
                        existing = x509.load_pem_x509_certificate(f.read())
                    if existing.not_valid_after_utc > datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=15):
                        need_gen = False
                except Exception:
                    need_gen = True

            if need_gen:
                now = datetime.datetime.now(datetime.timezone.utc)
                san_entries = []
                try:
                    ip_obj = ipaddress.ip_address(clean_host)
                    san_entries.append(x509.IPAddress(ip_obj))
                except ValueError:
                    san_entries.append(x509.DNSName(clean_host))
                    if "." in clean_host and not clean_host.startswith("*."):
                        parts = clean_host.split(".", 1)
                        if "." in parts[1]:
                            san_entries.append(x509.DNSName(f"*.{parts[1]}"))

                leaf_cert = (
                    x509.CertificateBuilder()
                    .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, clean_host[:64])]))
                    .issuer_name(self._ca_cert.subject)
                    .public_key(self._leaf_key.public_key())
                    .serial_number(x509.random_serial_number())
                    .not_valid_before(now - datetime.timedelta(days=1))
                    .not_valid_after(now + datetime.timedelta(days=365))  # <= 398 days for Android 11+/Chrome
                    .add_extension(x509.SubjectAlternativeName(san_entries), critical=False)
                    .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
                    .add_extension(
                        x509.KeyUsage(
                            digital_signature=True,
                            content_commitment=False,
                            key_encipherment=True,
                            data_encipherment=False,
                            key_agreement=False,
                            key_cert_sign=False,
                            crl_sign=False,
                            encipher_only=False,
                            decipher_only=False,
                        ),
                        critical=True,
                    )
                    .add_extension(
                        x509.SubjectKeyIdentifier.from_public_key(self._leaf_key.public_key()),
                        critical=False,
                    )
                    .add_extension(
                        x509.AuthorityKeyIdentifier.from_issuer_public_key(self._ca_key.public_key()),
                        critical=False,
                    )
                    .add_extension(
                        x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),
                        critical=False,
                    )
                    .sign(self._ca_key, hashes.SHA256())
                )
                with open(cert_file, "wb") as f:
                    f.write(leaf_cert.public_bytes(serialization.Encoding.PEM))

            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
            ctx.load_cert_chain(certfile=cert_file, keyfile=self.leaf_key_path)
            if len(self._ctx_cache) > 256:
                self._ctx_cache.clear()
            self._ctx_cache[clean_host] = ctx
            return ctx


class _BufferedSocketReader:
    """Minimal byte-exact reader over a blocking socket for HTTP/1.1 framing."""

    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.buf = bytearray()

    def _fill(self, min_bytes: int = 1) -> bool:
        while len(self.buf) < min_bytes:
            chunk = self.sock.recv(16384)
            if not chunk:
                return False
            self.buf.extend(chunk)
        return True

    def read_until(self, marker: bytes, max_bytes: int = 65536) -> Optional[bytes]:
        while True:
            idx = self.buf.find(marker)
            if idx != -1:
                end = idx + len(marker)
                out = bytes(self.buf[:end])
                del self.buf[:end]
                return out
            if len(self.buf) >= max_bytes:
                return None
            chunk = self.sock.recv(16384)
            if not chunk:
                return None
            self.buf.extend(chunk)

    def read_exact(self, n: int) -> bytes:
        out = bytearray()
        while len(out) < n:
            if self.buf:
                take = min(n - len(out), len(self.buf))
                out.extend(self.buf[:take])
                del self.buf[:take]
            else:
                chunk = self.sock.recv(min(65536, n - len(out)))
                if not chunk:
                    break
                out.extend(chunk)
        return bytes(out)

    def read_to_eof(self, cap: int = STREAM_THRESHOLD_BYTES) -> Tuple[bytes, bool]:
        out = bytearray(self.buf)
        self.buf.clear()
        truncated = False
        while True:
            chunk = self.sock.recv(32768)
            if not chunk:
                break
            if len(out) < cap:
                out.extend(chunk[: max(0, cap - len(out))])
            else:
                truncated = True
        return bytes(out), truncated

    def read_chunked(self) -> Tuple[bytes, int]:
        """Reads HTTP/1.1 chunked body and returns (decoded_bytes_capped, total_raw_bytes)."""
        out = bytearray()
        total = 0
        while True:
            line = self.read_until(b"\r\n", max_bytes=4096)
            if line is None:
                break
            size_hex = line.strip().split(b";", 1)[0].strip()
            try:
                chunk_len = int(size_hex, 16)
            except ValueError:
                break
            if chunk_len == 0:
                # Consume trailing headers + final CRLF
                while True:
                    trl = self.read_until(b"\r\n", max_bytes=4096)
                    if trl is None or trl == b"\r\n":
                        break
                break
            data = self.read_exact(chunk_len)
            self.read_exact(2)  # CRLF after chunk
            total += len(data)
            if len(out) < STREAM_THRESHOLD_BYTES:
                out.extend(data[: max(0, STREAM_THRESHOLD_BYTES - len(out))])
        return bytes(out), total


def _parse_headers(header_blob: bytes) -> Tuple[str, List[Tuple[str, str]], Dict[str, str]]:
    text = header_blob.decode("iso-8859-1", errors="replace")
    lines = text.split("\r\n")
    first_line = lines[0] if lines else ""
    raw_headers: List[Tuple[str, str]] = []
    lower_map: Dict[str, str] = {}
    for ln in lines[1:]:
        if not ln or ":" not in ln:
            continue
        k, v = ln.split(":", 1)
        k_s = k.strip()
        v_s = v.strip()
        raw_headers.append((k_s, v_s))
        lower_map[k_s.lower()] = v_s
    return first_line, raw_headers, lower_map


def _decode_body_preview(raw_bytes: bytes, content_encoding: str, content_type: str) -> str:
    if not raw_bytes:
        return ""
    data = raw_bytes
    enc = (content_encoding or "").lower()
    try:
        if "gzip" in enc:
            data = gzip.decompress(data)
        elif "deflate" in enc:
            try:
                data = zlib.decompress(data)
            except zlib.error:
                data = zlib.decompress(data, -zlib.MAX_WBITS)
    except Exception:
        pass

    ct = (content_type or "").lower()
    is_text = any(
        tok in ct
        for tok in ("json", "text/", "xml", "javascript", "ecmascript", "x-www-form-urlencoded", "graphql", "html", "css", "csv")
    )
    if not is_text and ct:
        if any(b in ct for b in ("image/", "video/", "audio/", "font/", "octet-stream", "protobuf", "zip", "pdf")):
            head_hex = data[:48].hex(" ")
            return f"[Binary: {content_type} • {len(data):,} bytes]\nHex: {head_hex}"

    sample = data[:MAX_BODY_PREVIEW_BYTES]
    # Heuristic binary detection if no content-type
    if not is_text and b"\x00" in sample[:512]:
        head_hex = sample[:48].hex(" ")
        return f"[Binary payload • {len(data):,} bytes]\nHex: {head_hex}"

    txt = sample.decode("utf-8", errors="replace")
    if len(data) > MAX_BODY_PREVIEW_BYTES:
        txt += f"\n\n... [truncated, total {len(data):,} bytes]"
    return txt


def build_curl_command(entry: dict) -> str:
    method = entry.get("method") or "GET"
    url = entry.get("url") or ""
    parts = ["curl", "-X", shlex.quote(method), shlex.quote(url)]
    skip = {"host", "content-length", "proxy-connection", "accept-encoding"}
    for k, v in (entry.get("req_headers") or []):
        if k.lower() in skip:
            continue
        parts.extend(["-H", shlex.quote(f"{k}: {v}")])
    body = entry.get("req_body") or ""
    if body and not body.startswith("[Binary"):
        parts.extend(["--data-raw", shlex.quote(body)])
    return " ".join(parts)


class NetworkCaptureProxy:
    """Local threaded HTTP/HTTPS + Transparent SNI debugging proxy."""

    def __init__(self, ca_dir: str):
        self.ca = DevCertificateAuthority(ca_dir)
        self._lock = threading.Lock()
        self._running = False
        self._sock: Optional[socket.socket] = None
        self._accept_thread: Optional[threading.Thread] = None
        self._port = 8888
        self._decrypt_https = True
        self._target_app = ""
        self._capture_mode = "proxy"  # 'proxy' | 'root_uid'
        self._next_id = 1
        self._entries: deque = deque(maxlen=MAX_CAPTURE_ITEMS)
        self._entries_by_id: Dict[int, dict] = {}
        self._stats = {"total": 0, "http": 0, "https": 0, "tls_errors": 0}
        self._upstream_ctx = ssl.create_default_context()

    @property
    def running(self) -> bool:
        return self._running

    @property
    def port(self) -> int:
        return self._port

    def status_dict(self) -> dict:
        with self._lock:
            ca_ready = os.path.exists(self.ca.ca_cert_path)
            ca_hash = self.ca.android_subject_hash_old() if (ca_ready and HAS_CRYPTO) else ""
            return {
                "running": self._running,
                "port": self._port,
                "decrypt_https": self._decrypt_https,
                "target_app": self._target_app,
                "capture_mode": self._capture_mode,
                "has_crypto": HAS_CRYPTO,
                "ca_ready": ca_ready,
                "ca_hash": ca_hash,
                "count": len(self._entries),
                "stats": dict(self._stats),
            }

    def start(self, port: int = 8888, decrypt_https: bool = True, target_app: str = "", capture_mode: str = "proxy") -> dict:
        self.stop()
        if decrypt_https and HAS_CRYPTO:
            self.ca.ensure_ca()
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            srv.bind(("127.0.0.1", int(port)))
        except OSError as e:
            srv.close()
            raise RuntimeError(f"পোর্ট {port} বাইন্ড করা যায়নি (হয়তো অন্য অ্যাপ ব্যবহার করছে): {e}") from e
        srv.listen(128)
        srv.settimeout(0.8)

        with self._lock:
            self._sock = srv
            self._port = int(port)
            self._decrypt_https = bool(decrypt_https and HAS_CRYPTO)
            self._target_app = (target_app or "").strip()
            self._capture_mode = capture_mode
            self._running = True

        self._accept_thread = threading.Thread(target=self._accept_loop, daemon=True)
        self._accept_thread.start()
        return self.status_dict()

    def stop(self) -> dict:
        with self._lock:
            self._running = False
            s = self._sock
            self._sock = None
        if s is not None:
            try:
                s.close()
            except Exception:
                pass
        if self._accept_thread and self._accept_thread.is_alive():
            self._accept_thread.join(timeout=1.5)
        self._accept_thread = None
        return self.status_dict()

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
            self._entries_by_id.clear()
            self._stats = {"total": 0, "http": 0, "https": 0, "tls_errors": 0}

    def _record(self, entry: dict) -> int:
        with self._lock:
            eid = self._next_id
            self._next_id += 1
            entry["id"] = eid
            entry["ts"] = time.strftime("%H:%M:%S")
            if "app_pkg" not in entry:
                entry["app_pkg"] = self._target_app or "All Apps"
            if len(self._entries) == self._entries.maxlen:
                dropped = self._entries.popleft()
                self._entries_by_id.pop(dropped.get("id"), None)
            self._entries.append(entry)
            self._entries_by_id[eid] = entry
            self._stats["total"] += 1
            m = entry.get("mode", "")
            if m == "HTTP":
                self._stats["http"] += 1
            elif m in ("HTTPS", "TUNNEL"):
                self._stats["https"] += 1
            elif m == "TLS_ERR":
                self._stats["tls_errors"] += 1
            return eid

    def get_entries_since(self, since_id: int = 0) -> List[dict]:
        """Returns lightweight summary rows for all entries with id > since_id."""
        with self._lock:
            out = []
            for e in self._entries:
                if e["id"] > since_id:
                    out.append(
                        {
                            "id": e["id"],
                            "ts": e["ts"],
                            "mode": e.get("mode", ""),
                            "method": e.get("method", ""),
                            "scheme": e.get("scheme", ""),
                            "host": e.get("host", ""),
                            "path": e.get("path", ""),
                            "url": e.get("url", ""),
                            "status": e.get("status", 0),
                            "content_type": e.get("content_type", ""),
                            "duration_ms": e.get("duration_ms", 0),
                            "req_size": e.get("req_size", 0),
                            "res_size": e.get("res_size", 0),
                            "error": e.get("error", ""),
                            "app_pkg": e.get("app_pkg", ""),
                        }
                    )
            return out

    def get_entry_detail(self, entry_id: int) -> Optional[dict]:
        with self._lock:
            e = self._entries_by_id.get(int(entry_id))
            if not e:
                return None
            detail = dict(e)
            detail["curl"] = build_curl_command(e)
            return detail

    def export_entries(self) -> List[dict]:
        with self._lock:
            return [dict(e) for e in self._entries]

    def _accept_loop(self) -> None:
        while self._running:
            srv = self._sock
            if srv is None:
                break
            try:
                client_sock, _ = srv.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(target=self._handle_client, args=(client_sock,), daemon=True).start()

    def _handle_client(self, client_sock: socket.socket) -> None:
        client_sock.settimeout(20.0)
        try:
            # Peek initial bytes to auto-detect Transparent TLS (0x16) vs HTTP/CONNECT
            peek = client_sock.recv(4096, socket.MSG_PEEK)
            if not peek:
                return
            if peek[0] == 0x16:
                # Transparent HTTPS redirected via Root `iptables REDIRECT`
                sni = parse_tls_sni(peek)
                if not sni:
                    return
                self._handle_tls_connection(client_sock, sni, 443, is_connect=False)
                return

            reader = _BufferedSocketReader(client_sock)
            hdr_blob = reader.read_until(b"\r\n\r\n")
            if not hdr_blob:
                return
            first_line, raw_headers, lower_hdr = _parse_headers(hdr_blob)
            parts = first_line.split(" ", 2)
            if len(parts) < 2:
                return
            method, target = parts[0].upper(), parts[1]

            if method == "CONNECT":
                host, port = self._split_host_port(target, 443)
                client_sock.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                self._handle_tls_connection(client_sock, host, port, is_connect=True)
                return

            # Plain HTTP (either absolute proxy URI or transparent relative URI)
            self._process_http_transaction(
                client_sock,
                reader,
                method=method,
                target=target,
                raw_headers=raw_headers,
                lower_hdr=lower_hdr,
                scheme="http",
                default_host=lower_hdr.get("host", ""),
                default_port=80,
            )
        except Exception:
            pass
        finally:
            try:
                client_sock.close()
            except Exception:
                pass

    @staticmethod
    def _split_host_port(hostport: str, default_port: int) -> Tuple[str, int]:
        hp = (hostport or "").strip()
        if hp.startswith("["):
            end = hp.find("]")
            if end != -1:
                host = hp[1:end]
                rest = hp[end + 1 :]
                if rest.startswith(":") and rest[1:].isdigit():
                    return host, int(rest[1:])
                return host, default_port
        if ":" in hp:
            h, p = hp.rsplit(":", 1)
            if p.isdigit():
                return h, int(p)
        return hp, default_port

    def _relay_tunnel(self, c_sock: socket.socket, host: str, port: int) -> None:
        t0 = time.perf_counter()
        up: Optional[socket.socket] = None
        tx_bytes = 0
        rx_bytes = 0
        err_msg = ""
        try:
            up = socket.create_connection((host, port), timeout=15.0)
            up.settimeout(20.0)
            c_sock.settimeout(20.0)
            socks = [c_sock, up]
            while self._running:
                r, _, x = select.select(socks, [], socks, 1.0)
                if x:
                    break
                if not r:
                    continue
                for s in r:
                    data = s.recv(32768)
                    if not data:
                        return
                    if s is c_sock:
                        up.sendall(data)
                        tx_bytes += len(data)
                    else:
                        c_sock.sendall(data)
                        rx_bytes += len(data)
        except Exception as e:
            err_msg = str(e)
        finally:
            if up is not None:
                try:
                    up.close()
                except Exception:
                    pass
            dur = int((time.perf_counter() - t0) * 1000)
            self._record(
                {
                    "mode": "TUNNEL",
                    "method": "CONNECT",
                    "scheme": "https",
                    "host": f"{host}:{port}" if port != 443 else host,
                    "path": "/",
                    "url": f"https://{host}" + (f":{port}" if port != 443 else ""),
                    "status": 200 if not err_msg else 502,
                    "content_type": "TLS Tunnel (Encrypted)",
                    "duration_ms": dur,
                    "req_size": tx_bytes,
                    "res_size": rx_bytes,
                    "req_headers": [],
                    "req_body": "HTTPS Decryption বন্ধ আছে — এনক্রিপ্টেড টানেল হিসেবে রিলে হয়েছে।",
                    "res_headers": [],
                    "res_body": "",
                    "error": err_msg,
                }
            )

    def _handle_tls_connection(self, client_sock: socket.socket, host: str, port: int, is_connect: bool) -> None:
        if not self._decrypt_https:
            self._relay_tunnel(client_sock, host, port)
            return

        t0 = time.perf_counter()
        try:
            server_ctx = self.ca.get_server_ssl_context(host)
            tls_client = server_ctx.wrap_socket(client_sock, server_side=True)
            tls_client.settimeout(20.0)
        except Exception as e:
            # Usually SSL Pinning or CA cert not trusted on Android device
            dur = int((time.perf_counter() - t0) * 1000)
            self._record(
                {
                    "mode": "TLS_ERR",
                    "method": "HTTPS",
                    "scheme": "https",
                    "host": f"{host}:{port}" if port != 443 else host,
                    "path": "/",
                    "url": f"https://{host}" + (f":{port}" if port != 443 else ""),
                    "status": 0,
                    "content_type": "TLS Handshake Failed",
                    "duration_ms": dur,
                    "req_size": 0,
                    "res_size": 0,
                    "req_headers": [],
                    "req_body": (
                        "অ্যাপটি আমাদের Dev CA সার্টিফিকেট রিজেক্ট করেছে।\n"
                        "কারণ:\n"
                        "1. ফোনে CA সার্টিফিকেট ইনস্টল করা হয়নি ('🔐 Install CA' ক্লিক করুন), অথবা\n"
                        "2. অ্যাপটি SSL Pinning ব্যবহার করছে (ডোমেইনটি ক্যাপচার হয়েছে, তবে এনক্রিপ্টেড বডি লকড)।"
                    ),
                    "res_headers": [],
                    "res_body": str(e),
                    "error": f"TLS rejected (CA untrusted / SSL Pinning): {e}",
                }
            )
            return

        # Serve one or more HTTP/1.1 requests over this decrypted TLS tunnel
        reader = _BufferedSocketReader(tls_client)
        try:
            for _ in range(50):
                hdr_blob = reader.read_until(b"\r\n\r\n")
                if not hdr_blob:
                    break
                first_line, raw_headers, lower_hdr = _parse_headers(hdr_blob)
                parts = first_line.split(" ", 2)
                if len(parts) < 2:
                    break
                method, target = parts[0].upper(), parts[1]
                keep_alive = self._process_http_transaction(
                    tls_client,
                    reader,
                    method=method,
                    target=target,
                    raw_headers=raw_headers,
                    lower_hdr=lower_hdr,
                    scheme="https",
                    default_host=host,
                    default_port=port,
                )
                if not keep_alive:
                    break
        finally:
            try:
                tls_client.close()
            except Exception:
                pass

    def _process_http_transaction(
        self,
        client_sock: socket.socket,
        reader: _BufferedSocketReader,
        method: str,
        target: str,
        raw_headers: List[Tuple[str, str]],
        lower_hdr: Dict[str, str],
        scheme: str,
        default_host: str,
        default_port: int,
    ) -> bool:
        t0 = time.perf_counter()

        # Resolve host, port, path, full URL
        if target.startswith("http://") or target.startswith("https://"):
            parsed = urllib.parse.urlsplit(target)
            scheme = parsed.scheme.lower()
            host = parsed.hostname or default_host
            port = parsed.port or (443 if scheme == "https" else 80)
            path = parsed.path or "/"
            if parsed.query:
                path += "?" + parsed.query
        else:
            host_hdr = lower_hdr.get("host") or default_host
            host, port = self._split_host_port(host_hdr, default_port)
            path = target if target.startswith("/") else "/" + target

        default_p = 443 if scheme == "https" else 80
        host_disp = host if port == default_p else f"{host}:{port}"
        full_url = f"{scheme}://{host_disp}{path}"

        # Read request body
        req_body_bytes = b""
        te_req = lower_hdr.get("transfer-encoding", "").lower()
        if "chunked" in te_req:
            req_body_bytes, _ = reader.read_chunked()
        elif "content-length" in lower_hdr:
            try:
                cl = int(lower_hdr["content-length"])
                if cl > 0:
                    req_body_bytes = reader.read_exact(cl)
            except ValueError:
                pass

        # Rebuild clean upstream HTTP/1.1 request
        up_lines = [f"{method} {path} HTTP/1.1"]
        has_host = False
        for k, v in raw_headers:
            kl = k.lower()
            if kl in ("proxy-connection", "proxy-authorization", "connection", "transfer-encoding", "content-length"):
                continue
            if kl == "host":
                has_host = True
            up_lines.append(f"{k}: {v}")
        if not has_host:
            up_lines.append(f"Host: {host_disp}")
        if req_body_bytes or method in ("POST", "PUT", "PATCH"):
            up_lines.append(f"Content-Length: {len(req_body_bytes)}")
        up_lines.append("Connection: close")
        up_head = ("\r\n".join(up_lines) + "\r\n\r\n").encode("iso-8859-1", errors="replace")

        status_code = 0
        res_headers_raw: List[Tuple[str, str]] = []
        res_headers_low: Dict[str, str] = {}
        res_body_bytes = b""
        res_total_size = 0
        err_msg = ""

        up_sock: Optional[socket.socket] = None
        try:
            raw_up = socket.create_connection((host, port), timeout=15.0)
            if scheme == "https":
                up_sock = self._upstream_ctx.wrap_socket(raw_up, server_hostname=host)
            else:
                up_sock = raw_up
            up_sock.settimeout(20.0)
            up_sock.sendall(up_head)
            if req_body_bytes:
                up_sock.sendall(req_body_bytes)

            up_reader = _BufferedSocketReader(up_sock)
            res_hdr_blob = up_reader.read_until(b"\r\n\r\n")
            if not res_hdr_blob:
                raise ConnectionError("Empty upstream response")
            status_line, res_headers_raw, res_headers_low = _parse_headers(res_hdr_blob)
            st_parts = status_line.split(" ", 2)
            status_code = int(st_parts[1]) if len(st_parts) >= 2 and st_parts[1].isdigit() else 200
            reason = st_parts[2] if len(st_parts) >= 3 else "OK"

            no_body = method == "HEAD" or (100 <= status_code < 200) or status_code in (204, 304)
            te_res = res_headers_low.get("transfer-encoding", "").lower()

            if no_body:
                res_body_bytes = b""
                res_total_size = 0
                out_head = self._build_client_res_headers(status_code, reason, res_headers_raw, 0, strip_len=False)
                client_sock.sendall(out_head)
            elif "chunked" in te_res:
                res_body_bytes, res_total_size = up_reader.read_chunked()
                out_head = self._build_client_res_headers(
                    status_code, reason, res_headers_raw, len(res_body_bytes), strip_len=False
                )
                if len(res_body_bytes) <= 65536:
                    client_sock.sendall(out_head + res_body_bytes)
                else:
                    client_sock.sendall(out_head)
                    client_sock.sendall(res_body_bytes)
            elif "content-length" in res_headers_low:
                cl_res = int(res_headers_low["content-length"])
                res_total_size = cl_res
                out_head = self._build_client_res_headers(status_code, reason, res_headers_raw, cl_res, strip_len=False)
                if cl_res <= STREAM_THRESHOLD_BYTES:
                    res_body_bytes = up_reader.read_exact(cl_res)
                    if cl_res <= 65536:
                        client_sock.sendall(out_head + res_body_bytes)
                    else:
                        client_sock.sendall(out_head)
                        if res_body_bytes:
                            client_sock.sendall(res_body_bytes)
                else:
                    client_sock.sendall(out_head)
                    # Stream large payload directly to phone while sampling first 256 KB
                    rem = cl_res
                    sample = bytearray()
                    while rem > 0:
                        chunk = up_reader.read_exact(min(65536, rem))
                        if not chunk:
                            break
                        client_sock.sendall(chunk)
                        if len(sample) < MAX_BODY_PREVIEW_BYTES:
                            sample.extend(chunk[: MAX_BODY_PREVIEW_BYTES - len(sample)])
                        rem -= len(chunk)
                    res_body_bytes = bytes(sample)
            else:
                res_body_bytes, _ = up_reader.read_to_eof()
                res_total_size = len(res_body_bytes)
                out_head = self._build_client_res_headers(
                    status_code, reason, res_headers_raw, len(res_body_bytes), strip_len=False
                )
                client_sock.sendall(out_head)
                if res_body_bytes:
                    client_sock.sendall(res_body_bytes)
        except Exception as e:
            err_msg = str(e)
            if status_code == 0:
                status_code = 502
            try:
                body_err = f"ADB Control Pro Proxy Error: {err_msg}".encode("utf-8")
                client_sock.sendall(
                    f"HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nContent-Length: {len(body_err)}\r\nConnection: close\r\n\r\n".encode(
                        "ascii"
                    )
                    + body_err
                )
            except Exception:
                pass
        finally:
            if up_sock is not None:
                try:
                    up_sock.close()
                except Exception:
                    pass

        dur = int((time.perf_counter() - t0) * 1000)
        req_ct = lower_hdr.get("content-type", "")
        res_ct = res_headers_low.get("content-type", "")
        self._record(
            {
                "mode": "HTTPS" if scheme == "https" else "HTTP",
                "method": method,
                "scheme": scheme,
                "host": host_disp,
                "path": path,
                "url": full_url,
                "status": status_code,
                "content_type": res_ct.split(";", 1)[0].strip() if res_ct else "",
                "duration_ms": dur,
                "req_size": len(req_body_bytes),
                "res_size": res_total_size,
                "req_headers": raw_headers,
                "req_body": _decode_body_preview(req_body_bytes, lower_hdr.get("content-encoding", ""), req_ct),
                "res_headers": res_headers_raw,
                "res_body": _decode_body_preview(res_body_bytes, res_headers_low.get("content-encoding", ""), res_ct),
                "error": err_msg,
            }
        )
        client_conn = lower_hdr.get("connection", "").lower()
        return (not err_msg) and (client_conn != "close")

    @staticmethod
    def _build_client_res_headers(
        status_code: int,
        reason: str,
        raw_headers: List[Tuple[str, str]],
        content_length: int,
        strip_len: bool = False,
    ) -> bytes:
        lines = [f"HTTP/1.1 {status_code} {reason}"]
        for k, v in raw_headers:
            kl = k.lower()
            if kl in ("transfer-encoding", "content-length", "connection", "keep-alive", "proxy-connection"):
                continue
            lines.append(f"{k}: {v}")
        if not strip_len:
            lines.append(f"Content-Length: {content_length}")
        lines.append("Connection: keep-alive")
        return ("\r\n".join(lines) + "\r\n\r\n").encode("iso-8859-1", errors="replace")
