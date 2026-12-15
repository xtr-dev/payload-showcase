/**
 * Image build step, run right after `next build`: copies whole packages, with every package they
 * depend on, from the project's node_modules into .next/standalone.
 *
 * The standalone build only holds the node_modules files that Next.js' output file tracing found
 * an import of. A package that is loaded with a bundler-ignored import is not traced: the billing
 * plugin loads pdfmake as `import(/* webpackIgnore: true *\/ 'pdfmake')`, so Node resolves it at
 * run time from node_modules, and a standalone build without this step answers every invoice PDF
 * with "Invoice PDFs need the pdfmake package, which is not installed".
 *
 * Each package is copied whole (its font and data files too) and its dependencies are found the
 * way Node finds them, from the package's real directory upwards. Symlinks on the way, which is
 * how pnpm links a package to its dependencies, are recreated as the same relative symlinks, so
 * the copied tree resolves in the image exactly as it does in the project.
 *
 * Usage: node docker/copy-packages.mjs <project directory> <standalone directory> <package>...
 */
import fs from 'node:fs'
import path from 'node:path'

const [projectArg, outputArg, ...packages] = process.argv.slice(2)
if (!projectArg || !outputArg || packages.length === 0) {
  throw new Error(
    'Usage: node docker/copy-packages.mjs <project directory> <standalone directory> <package>...',
  )
}
const project = fs.realpathSync(projectArg)
const output = path.resolve(outputArg)

/** Fails when `file` lies outside the project, which a copy into the image could not keep. */
const insideProject = (file) => {
  const relative = path.relative(project, file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${file} is outside ${project}, so it cannot be copied into the image`)
  }
  return relative
}

const copiedDirectories = new Set()
let symlinks = 0

/**
 * Copies `location` (a path in the project) to the same path in the output. A symlink becomes the
 * same symlink, and its target is copied in turn. Returns the real directory it leads to.
 */
const copyLocation = (location) => {
  const relative = insideProject(location)
  const stat = fs.lstatSync(location)
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(location)
    const resolved = path.resolve(path.dirname(location), target)
    insideProject(resolved)
    const link = path.join(output, relative)
    fs.mkdirSync(path.dirname(link), { recursive: true })
    // The traced output holds this link already when Next.js traced a file of the package; the
    // link it made points to the same place, so it is kept.
    if (!fs.existsSync(link) && !isLink(link)) {
      fs.symlinkSync(
        path.isAbsolute(target) ? path.relative(path.dirname(location), resolved) : target,
        link,
      )
      symlinks++
    }
    return copyLocation(resolved)
  }
  if (!copiedDirectories.has(location)) {
    copiedDirectories.add(location)
    fs.cpSync(location, path.join(output, relative), {
      recursive: true,
      force: true,
      verbatimSymlinks: true,
    })
  }
  return location
}

const isLink = (file) => {
  try {
    return fs.lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

/** Where Node finds package `name` for code in `directory`: the nearest node_modules/<name> up the tree. */
const findPackage = (name, directory) => {
  for (let dir = directory; ; dir = path.dirname(dir)) {
    if (path.basename(dir) !== 'node_modules') {
      const candidate = path.join(dir, 'node_modules', name)
      if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
    }
    if (dir === project || dir === path.dirname(dir)) return undefined
  }
}

const visited = new Set()
const copyPackage = (name, from, requiredBy) => {
  const location = findPackage(name, from)
  if (!location) throw new Error(`${name}, needed by ${requiredBy}, is not installed`)
  const realDirectory = copyLocation(location)
  if (visited.has(realDirectory)) return
  visited.add(realDirectory)
  const manifest = JSON.parse(fs.readFileSync(path.join(realDirectory, 'package.json'), 'utf8'))
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    copyPackage(dependency, realDirectory, manifest.name)
  }
  // An optional dependency may be left out on this platform; when it is installed it is needed.
  for (const dependency of Object.keys(manifest.optionalDependencies ?? {})) {
    if (findPackage(dependency, realDirectory))
      copyPackage(dependency, realDirectory, manifest.name)
  }
}

for (const name of packages) copyPackage(name, project, 'the project')

console.log(
  `Copied ${packages.join(', ')} into ${outputArg}: ${visited.size} packages, ${symlinks} symlinks.`,
)
