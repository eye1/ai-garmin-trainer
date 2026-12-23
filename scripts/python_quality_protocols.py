"""Analysis-only Vulture protocol/public-entry names; never imported or executed."""

from http.server import BaseHTTPRequestHandler
from socketserver import ThreadingMixIn

BaseHTTPRequestHandler.do_GET
BaseHTTPRequestHandler.do_POST
BaseHTTPRequestHandler.log_message
ThreadingMixIn.daemon_threads
