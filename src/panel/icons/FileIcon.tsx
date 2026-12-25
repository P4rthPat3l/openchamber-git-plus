import type { HostThemeMode } from '@openchamber/sdk';
import { createContext, useContext } from 'react';
import sprite from './sprite.svg' with { type: 'text' };

// The icons and the choice between them are those of OpenChamber's Git tab. An extension cannot
// borrow them while running, so both are copied here. See LICENSE beside this file.

const IDS = new Set(Array.from(sprite.matchAll(/<symbol id="([^"]+)"/g), (match) => match[1]));

const lookup = (icons: Record<string, string>) =>
  new Map(Object.entries(icons).flatMap(([icon, keys]) => keys.split(' ').map((key) => [key, icon] as const)));

const BY_NAME = lookup({
  babel: '.babelrc',
  bun: 'bun.lockb bun.lock',
  cmake: 'cmakelists.txt',
  docker: 'dockerfile',
  eslint: '.eslintrc',
  git: '.gitignore .gitattributes .gitmodules',
  jsconfig: 'jsconfig.json',
  json: 'composer.lock',
  makefile: 'makefile gnumakefile',
  npm: '.npmrc package-lock.json',
  pnpm: 'pnpm-lock.yaml',
  prettier: '.prettierrc',
  ruby: 'gemfile rakefile podfile vagrantfile guardfile brewfile fastfile appfile matchfile pluginfile scanfile snapfile gemfile.lock',
  toml: 'cargo.lock poetry.lock',
  tsconfig: 'tsconfig.json',
  yaml: 'procfile pubspec.lock',
  yarn: '.yarnrc yarn.lock',
});
const BY_EXTENSION = lookup({
  asciidoc: 'adoc',
  assembly: 'asm s',
  audio: 'mp3 wav flac ogg',
  bibliography: 'bib bst',
  c: 'h',
  clojure: 'clj cljs cljc edn',
  console: 'env sh bash zsh fish ksh csh tcsh bat cmd',
  cpp: 'cc cxx c++ hpp hxx hh h++ ino',
  crystal: 'cr',
  csharp: 'cs csx cake',
  css: 'pcss postcss',
  d: 'di',
  database: 'sql psql plsql mysql pgsql sqlite',
  diff: 'patch',
  elixir: 'ex exs',
  erlang: 'erl hrl',
  favicon: 'ico',
  fsharp: 'fs fsx fsi',
  go: 'mod',
  graphql: 'gql',
  groovy: 'gradle gvy gy gsh',
  handlebars: 'hbs mustache',
  haskell: 'hs lhs',
  html: 'htm xhtml vue svelte astro ejs cshtml razor jsp gohtml tmpl eex heex leex',
  image: 'png jpg jpeg gif webp avif bmp',
  javascript: 'js mjs cjs',
  json: 'jsonc json5 jsonl ndjson geojson webmanifest code-workspace har ipynb gltf tfstate tsbuildinfo',
  julia: 'jl',
  kotlin: 'kt kts',
  lisp: 'cl el',
  makefile: 'mk',
  markdown: 'rmd md mdx mdown mkd',
  nim: 'nims nimble',
  'objective-c': 'm mm',
  ocaml: 'ml mli',
  perl: 'pl pm pod t',
  php: 'phtml php3 php4 php5 php7 phps tpl ctp phpt inc',
  powerpoint: 'ppt pptx',
  powershell: 'ps1 psm1 psd1',
  puppet: 'pp',
  python: 'py pyw pyx pxd pxi pyi gyp gypi bzl',
  r: 'rnw',
  react: 'jsx',
  react_ts: 'tsx',
  reason: 're rei',
  ruby: 'rb erb rake gemspec ru podspec thor jbuilder rabl builder',
  rust: 'rs',
  sass: 'scss',
  scala: 'sc',
  scheme: 'scm ss rkt',
  settings: 'ini cfg conf config properties service desktop htaccess',
  shader: 'glsl vert frag geom comp hlsl fx cg',
  solidity: 'sol',
  stylus: 'styl',
  terraform: 'tf tfvars hcl',
  tex: 'latex sty cls',
  twig: 'njk jinja jinja2 j2 nunjucks',
  typescript: 'ts mts cts',
  video: 'mp4 mov avi mkv webm',
  vim: 'vimrc',
  vlang: 'v vsh',
  webassembly: 'wat wast',
  word: 'doc docx',
  xml: 'xsl xslt xsd dtd plist svg rss atom xaml csproj vbproj fsproj props targets nuspec resx wxs storyboard xib',
  yaml: 'yml kubeconfig ansible',
  zip: 'tgz gz rar 7z',
});

export const ThemeMode = createContext<HostThemeMode>('dark');

function iconName(path: string, mode: HostThemeMode): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const extension = name.slice(name.lastIndexOf('.') + 1);
  let icon = BY_NAME.get(name);
  if (!icon && name.startsWith('.env')) icon = 'settings';
  if (!icon && name.endsWith('.excalidraw.md')) icon = 'excalidraw';
  // Many icons are named after the extension they stand for.
  icon ??= BY_EXTENSION.get(extension) ?? (name.includes('.') ? extension : 'document');
  if (!IDS.has(icon)) icon = 'document';
  return mode === 'light' && IDS.has(`${icon}_light`) ? `${icon}_light` : icon;
}

export function FileIcon({ path }: { path: string }) {
  const mode = useContext(ThemeMode);
  return (
    <svg className="file-icon" aria-hidden>
      <use href={`#${iconName(path, mode)}`} />
    </svg>
  );
}

/**
 * The symbols every `FileIcon` points at. It stays rendered at no size, because gradients paint
 * nothing inside an element with `display: none`.
 */
export function FileIconSprite() {
  return <div className="icon-sprite" aria-hidden dangerouslySetInnerHTML={{ __html: sprite }} />;
}
