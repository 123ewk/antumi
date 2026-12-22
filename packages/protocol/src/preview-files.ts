// How a file an agent wrote is served to the frame that shows it, by Electron main and by the web
// gateway alike.

export const PREVIEW_MAX_BYTES = 32 * 1024 * 1024

export const PREVIEW_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf'
}

// The page may style itself and run its own scripts, but reach nothing else: no network, no other
// frames, no forms, no parent. The renderer's sandbox on the frame keeps it off the app too. The
// frame has no origin of its own (sandboxed), so its files are named by where they come from, not 'self'.
export const previewPolicy = (source: string) => [
  "default-src 'none'", `style-src ${source} 'unsafe-inline'`, `img-src ${source} data: blob:`, `font-src ${source} data:`,
  `script-src ${source} 'unsafe-inline'`, `media-src ${source} data: blob:`, "connect-src 'none'", "frame-src 'none'",
  "base-uri 'none'", "form-action 'none'"
].join('; ')
