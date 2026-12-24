// Static server for the test fixtures, over HTTPS so the page can live at the
// real https://www.netflix.com origin (mapped to 127.0.0.1 by the browser's
// host resolver). That way the extension is tested exactly as it ships, with
// no test-only changes to its manifest.
//
// It also records every path requested, so a test can assert the extension
// itself made no calls.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures');
const requests = [];

function send(res, file, type) {
  fs.readFile(file, function (err, buf) {
    if (err) { res.writeHead(404); res.end('missing'); return; }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}

// Media needs byte ranges or the browser refuses to seek in it, which would
// make every position test meaningless.
function sendMedia(req, res, file, type) {
  fs.stat(file, function (err, st) {
    if (err) { res.writeHead(404); res.end('missing'); return; }
    const range = req.headers.range;
    const headers = {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    };
    if (!range) {
      headers['Content-Length'] = st.size;
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(res);
      return;
    }
    const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
    const start = m[1] ? parseInt(m[1], 10) : 0;
    const end = m[2] ? parseInt(m[2], 10) : st.size - 1;
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + st.size;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    fs.createReadStream(file, { start: start, end: end }).pipe(res);
  });
}

function handler(req, res) {
  const u = new URL(req.url, 'https://www.netflix.com');
  requests.push(u.pathname + (u.search || ''));
  if (u.pathname === '/__requests') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(requests));
    return;
  }
  if (u.pathname.startsWith('/media/')) {
    sendMedia(req, res, path.join(FIXTURES, path.basename(u.pathname)),
      u.pathname.endsWith('.webm') ? 'video/webm' : 'video/mp4');
    return;
  }
  if (u.pathname.startsWith('/watch/')) {
    send(res, path.join(FIXTURES, 'watch.html'), 'text/html; charset=utf-8');
    return;
  }
  if (u.pathname.startsWith('/detail/')) {
    send(res, path.join(FIXTURES, 'prime.html'), 'text/html; charset=utf-8');
    return;
  }
  if (u.pathname.startsWith('/title/')) {
    send(res, path.join(FIXTURES, 'title.html'), 'text/html; charset=utf-8');
    return;
  }
  res.writeHead(404);
  res.end('not found');
}

function createServer() {
  return http.createServer(handler);
}

function createHttpsServer(certDir) {
  return https.createServer({
    key: fs.readFileSync(path.join(certDir, 'key.pem')),
    cert: fs.readFileSync(path.join(certDir, 'cert.pem'))
  }, handler);
}

module.exports = { createServer: createServer, createHttpsServer: createHttpsServer, requests: requests };
