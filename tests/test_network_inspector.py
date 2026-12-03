import gzip
import http.server
import json
import os
import re
import shutil
import socket
import socketserver
import ssl
import tempfile
import threading
import time
import unittest

from network_inspector import (
    DevCertificateAuthority,
    HAS_CRYPTO,
    NetworkCaptureProxy,
    _decode_body_preview,
    build_curl_command,
    parse_tls_sni,
)


def _read_http_response(sock: socket.socket) -> bytes:
    data = bytearray()
    while True:
        chunk = sock.recv(4096)
        if not chunk:
            break
        data.extend(chunk)
        if b"\r\n\r\n" in data:
            hdr, body = data.split(b"\r\n\r\n", 1)
            m = re.search(rb"Content-Length:\s*(\d+)", hdr, re.I)
            if m and len(body) >= int(m.group(1)):
                break
    return bytes(data)


class TestNetworkInspector(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix="adbpro_unit_ca_")

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    @unittest.skipUnless(HAS_CRYPTO, "cryptography package required")
    def test_ca_generation_and_android_hash(self):
        ca = DevCertificateAuthority(self.tmp_dir)
        info = ca.ensure_ca()
        self.assertEqual(len(info["android_hash"]), 8)
        self.assertTrue(all(c in "0123456789abcdef" for c in info["android_hash"]))
        self.assertTrue(os.path.exists(info["ca_cert_path"]))
        self.assertTrue(os.path.exists(info["android_cert_path"]))
        # Calling ensure_ca again is idempotent and preserves hash
        info2 = ca.ensure_ca()
        self.assertEqual(info["android_hash"], info2["android_hash"])

    def test_parse_tls_sni_real_client_hello(self):
        self.assertIsNone(parse_tls_sni(b"GET / HTTP/1.1\r\n\r\n"))
        self.assertIsNone(parse_tls_sni(b""))

        s1, s2 = socket.socketpair()
        try:
            def _send_hello():
                try:
                    ctx = ssl.create_default_context()
                    ctx.wrap_socket(s1, server_hostname="api.adbcontrol.test")
                except Exception:
                    pass

            t = threading.Thread(target=_send_hello, daemon=True)
            t.start()
            s2.settimeout(2.0)
            hello = s2.recv(4096)
            self.assertEqual(parse_tls_sni(hello), "api.adbcontrol.test")
        finally:
            s1.close()
            s2.close()

    def test_decode_body_preview_gzip_and_binary(self):
        raw = b'{"status":"ok","msg":"hello"}'
        gz = gzip.compress(raw)
        self.assertEqual(_decode_body_preview(gz, "gzip", "application/json"), raw.decode())

        bin_txt = _decode_body_preview(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", "", "image/png")
        self.assertIn("[Binary: image/png", bin_txt)

    def test_build_curl_command(self):
        cmd = build_curl_command(
            {
                "method": "POST",
                "url": "https://api.example.com/v1/items",
                "req_headers": [("Host", "api.example.com"), ("Authorization", "Bearer tok123"), ("Content-Length", "10")],
                "req_body": '{"a":1}',
            }
        )
        self.assertIn("curl -X POST", cmd)
        self.assertIn("Authorization: Bearer tok123", cmd)
        self.assertNotIn("Content-Length", cmd)
        self.assertIn("--data-raw", cmd)

    @unittest.skipUnless(HAS_CRYPTO, "cryptography package required")
    def test_live_http_https_mitm_and_tunnel_proxy(self):
        class MockBackend(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps({"ok": True, "path": self.path}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                ln = int(self.headers.get("Content-Length", "0"))
                req_data = self.rfile.read(ln).decode("utf-8", errors="replace")
                body = json.dumps({"echo": req_data}).encode()
                self.send_response(201)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        proxy = NetworkCaptureProxy(self.tmp_dir)
        ca_info = proxy.ca.ensure_ca()

        http_srv = socketserver.TCPServer(("127.0.0.1", 0), MockBackend)
        http_port = http_srv.server_address[1]
        threading.Thread(target=http_srv.serve_forever, daemon=True).start()

        https_srv = socketserver.TCPServer(("127.0.0.1", 0), MockBackend)
        https_port = https_srv.server_address[1]
        https_srv.socket = proxy.ca.get_server_ssl_context("127.0.0.1").wrap_socket(https_srv.socket, server_side=True)
        threading.Thread(target=https_srv.serve_forever, daemon=True).start()

        # Pick an ephemeral free port for proxy
        with socket.socket() as tmp_s:
            tmp_s.bind(("127.0.0.1", 0))
            proxy_port = tmp_s.getsockname()[1]

        proxy._upstream_ctx = ssl.create_default_context(cafile=ca_info["ca_cert_path"])
        proxy.start(port=proxy_port, decrypt_https=True, target_app="com.unit.test", capture_mode="proxy")

        try:
            # 1. Plain HTTP POST
            with socket.create_connection(("127.0.0.1", proxy_port), timeout=5) as s:
                payload = b'{"x":42}'
                s.sendall(
                    f"POST http://127.0.0.1:{http_port}/submit HTTP/1.1\r\n"
                    f"Host: 127.0.0.1:{http_port}\r\n"
                    f"Content-Type: application/json\r\n"
                    f"Content-Length: {len(payload)}\r\n"
                    f"Connection: close\r\n\r\n".encode()
                    + payload
                )
                resp = _read_http_response(s)
                self.assertIn(b"201", resp)
                self.assertIn(b"42", resp)

            # 2. HTTPS CONNECT MITM (strict RFC 5280 validation)
            client_ctx = ssl.create_default_context(cafile=ca_info["ca_cert_path"])
            with socket.create_connection(("127.0.0.1", proxy_port), timeout=5) as raw_s:
                raw_s.sendall(f"CONNECT 127.0.0.1:{https_port} HTTP/1.1\r\nHost: 127.0.0.1:{https_port}\r\n\r\n".encode())
                est = raw_s.recv(1024)
                self.assertIn(b"200 Connection Established", est)
                with client_ctx.wrap_socket(raw_s, server_hostname="127.0.0.1") as tls_s:
                    tls_s.sendall(
                        f"GET /secure/data HTTP/1.1\r\nHost: 127.0.0.1:{https_port}\r\nConnection: close\r\n\r\n".encode()
                    )
                    resp2 = _read_http_response(tls_s)
                    self.assertIn(b"200", resp2)
                    self.assertIn(b"/secure/data", resp2)

            time.sleep(0.15)
            entries = proxy.get_entries_since(0)
            self.assertEqual(len(entries), 2)
            d1 = proxy.get_entry_detail(entries[0]["id"])
            d2 = proxy.get_entry_detail(entries[1]["id"])
            self.assertEqual(d1["mode"], "HTTP")
            self.assertEqual(d1["status"], 201)
            self.assertEqual(d2["mode"], "HTTPS")
            self.assertEqual(d2["status"], 200)
            self.assertIn("/secure/data", d2["res_body"])
        finally:
            proxy.stop()
            http_srv.shutdown()
            http_srv.server_close()
            https_srv.shutdown()
            https_srv.server_close()


if __name__ == "__main__":
    unittest.main()
