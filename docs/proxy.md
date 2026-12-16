# Cross-origin images and proxies

With the default `allowTaint: false`, html2canvas-pro tries to load a cross-origin image using CORS when no proxy is configured. The image host must allow the page origin. If the host supports CORS, setting `useCORS: true` also gives CORS priority over a configured proxy.

## Using a proxy

For images you are authorized to fetch, a backend can serve image bytes from approved origins. The library sends a GET request with an encoded `url` and `responseType=blob`. The endpoint should return the image bytes with the corresponding media type and allow the application origin.

```js
import html2canvas, { createStrictValidator } from 'html2canvas-pro';

const canvas = await html2canvas(element, {
    proxy: 'https://images.example.com/proxy',
    validator: createStrictValidator(['images.example.com'])
});
```

The client validator restricts the proxy endpoint. The server must authorize each destination independently, including redirects, and limit response sizes and request duration. Only render trusted DOM content.

## Local test fixtures

`pnpm start` runs the test page server on loopback port 8080 and the fixture server on port 8081. The test route in `tests/proxy.cjs` reads repository image fixtures under `tests/assets`. It never forwards a network request. The test harness opts in to localhost URLs with `createDefaultValidator({ allowLocalhostProxy: true })`. This exception is confined to local tests. The npm archive excludes both servers.
