// The node-pty binding a remote Linux backend ships, built for servers older than Ubuntu 20.04:
// Docker runs manylinux2014 (CentOS 7, glibc 2.17) with the GCC 10 that Node's addon headers need.
// Node 16 only drives node-gyp there: it is the newest LTS that runs on glibc 2.17, and it builds
// against Node 24's headers, which is what makes the binding Node-API, so the Node 24 every backend
// runs loads it. libstdc++ and libgcc are linked in and bound to the binding itself: the image's
// are newer than CentOS 7's, and a call left to the system libstdc++ would free its strings here
// (docs/WSL.md 打包).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertLinuxBindingCompatible } from './linux-binding-compatibility.mjs'

const desktop = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const repo = path.resolve(desktop, '../..')

// Dated tags: a release is rebuilt with the image it was built with.
const IMAGES = {
  x64: 'quay.io/pypa/manylinux2014_x86_64:2026.12.03-1',
  arm64: 'quay.io/pypa/manylinux2014_aarch64:2026.12.04-1'
}
// Node's own builds stopped running on glibc 2.17 after 16, so this is a build tool only.
const BUILD_NODE = {
  version: 'v16.20.2',
  files: {
    x64: { name: 'node-v16.20.2-linux-x64.tar.xz', sha256: '874463523f26ed528634580247f403d200ba17a31adf2de98a7b124c6eb33d87' },
    arm64: { name: 'node-v16.20.2-linux-arm64.tar.xz', sha256: 'e88d86154d1ce53dc52fd74d79d4bfdf0b05f58c0bb2639adfa36e9378b770c4' }
  }
}
// The Node the backend runs, and so the headers to build against (managed-node.ts's version).
const TARGET_NODE = '24.22.3'
const NODE_SOURCES = ['https://nodejs.org/dist', 'https://npmmirror.com/mirrors/node']
const NODE_GYP = '10.3.1'

const BUILD_SCRIPT = [
  'set -euo pipefail',
  'arch=$1; archive=$2; target=$3',
  // The image's GCC 4.8 is too old for Node 24's headers; devtoolset-10 is its GCC 10.
  'export PATH="/opt/rh/devtoolset-10/root/usr/bin:/opt/python/cp39-cp39/bin:$PATH"',
  'export npm_config_python=/opt/python/cp39-cp39/bin/python3',
  'mkdir -p /opt/node16',
  'tar -xJf "/cache/$archive" -C /opt/node16 --strip-components=1',
  'export PATH="/opt/node16/bin:$PATH"',
  // The mount may carry macOS resource forks; the build wants the package's own files only.
  'mkdir /tmp/node-pty',
  "tar -C /src/node-pty --exclude '._*' --exclude ./build --exclude ./node_modules -cf - . | tar -C /tmp/node-pty -xf -",
  'mkdir -p /tmp/node-pty/node_modules/node-addon-api',
  "tar -C /src/node-addon-api --exclude '._*' -cf - . | tar -C /tmp/node-pty/node_modules/node-addon-api -xf -",
  'mkdir /tmp/node-gyp && cd /tmp/node-gyp',
  'npm init -y > /dev/null',
  `npm install --ignore-scripts --no-audit --no-fund --loglevel=error node-gyp@${NODE_GYP} > /dev/null`,
  'cd /tmp/node-pty',
  'CXXFLAGS="-O2" LDFLAGS="-static-libstdc++ -static-libgcc -Wl,--exclude-libs,ALL -Wl,-Bsymbolic" \\',
  '  /tmp/node-gyp/node_modules/.bin/node-gyp rebuild --target="$target" --arch="$arch" --dist-url="${NODE_DIST_URL:-https://nodejs.org/download/release}"',
  'install -m 0644 build/Release/pty.node "/out/pty-linux-$arch.node"'
].join('\n')

const value = (flag) => {
  const at = process.argv.indexOf(flag)
  return at === -1 ? null : process.argv[at + 1] ?? null
}
const arch = value('--arch') ?? 'x64'
if (!(arch in IMAGES)) throw new Error(`[build-linux-pty] no image for --arch ${arch}`)
const out = path.resolve(value('--out') ?? path.join(desktop, 'build', 'linux-pty'))

const ptyRequire = createRequire(path.join(repo, 'packages/daemon/package.json'))
const ptyRoot = path.dirname(ptyRequire.resolve('node-pty/package.json'))
// The build has to use the node-addon-api the lockfile installed, not whatever npm resolves today.
const addonApiRoot = path.dirname(createRequire(path.join(ptyRoot, 'package.json')).resolve('node-addon-api/package.json'))
const nodeArchive = await buildNode(arch)
const cache = path.dirname(nodeArchive)

mkdirSync(out, { recursive: true })
const binding = path.join(out, `pty-linux-${arch}.node`)
rmSync(binding, { force: true })
try {
  execFileSync('docker', [
    'run', '--rm', '--interactive',
    '--platform', arch === 'x64' ? 'linux/amd64' : 'linux/arm64',
    '-v', `${ptyRoot}:/src/node-pty:ro`,
    '-v', `${addonApiRoot}:/src/node-addon-api:ro`,
    '-v', `${cache}:/cache:ro`,
    '-v', `${out}:/out`,
    '--entrypoint', 'bash', IMAGES[arch], '-s', arch, BUILD_NODE.files[arch].name, TARGET_NODE
  ], { input: BUILD_SCRIPT, stdio: ['pipe', 'inherit', 'inherit'] })
} catch (error) {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error('[build-linux-pty] Docker is needed: the binding is built on CentOS 7')
  throw error
}

const bytes = readFileSync(binding)
assertLinuxBindingCompatible(bytes, 'remote-legacy')
// The build host can load its own architecture's binding: doing so is the check beyond the symbols.
if (process.platform === 'linux' && process.arch === arch) createRequire(import.meta.url)(binding)
console.log(`[build-linux-pty] ${path.relative(repo, binding)} ${(bytes.length / 1024).toFixed(0)}KB ${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}`)

// The archive in the build folder, fetched once and checked; the mirror counts the same.
async function buildNode(arch) {
  const { name, sha256 } = BUILD_NODE.files[arch]
  const dir = path.join(desktop, 'build', 'node', BUILD_NODE.version)
  const file = path.join(dir, name)
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const cached = existsSync(file) ? readFileSync(file) : null
  if (cached && digest(cached) === sha256) return file
  for (const source of NODE_SOURCES) {
    const bytes = await fetch(`${source}/${BUILD_NODE.version}/${name}`, { signal: AbortSignal.timeout(15 * 60_000) })
      .then((response) => (response.ok ? response.arrayBuffer() : null))
      .then((body) => (body ? Buffer.from(body) : null))
      .catch(() => null)
    if (!bytes || digest(bytes) !== sha256) continue
    mkdirSync(dir, { recursive: true })
    writeFileSync(`${file}.part`, bytes)
    renameSync(`${file}.part`, file)
    return file
  }
  throw new Error(`[build-linux-pty] could not download ${name}`)
}
