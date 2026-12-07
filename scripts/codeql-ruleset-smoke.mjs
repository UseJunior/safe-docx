// THROWAWAY: deliberately vulnerable pattern to exercise the CodeQL merge-protection ruleset.
// This PR is never merged; it is closed and its branch deleted after the test.
import http from 'node:http';

http
  .createServer((req, res) => {
    const pattern = new URL(req.url, 'http://localhost').searchParams.get('q');
    const re = new RegExp(pattern);
    res.end(String(re.test('safe-docx')));
  })
  .listen(0);
