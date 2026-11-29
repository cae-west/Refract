const fs = require('fs');
const path = require('path');
function cleanMarkdown(source) {
  const lines = source.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
  const output = [];
  let inFence = false;
  const fence = new RegExp('^\\s*' + String.fromCharCode(96) + '{3,}|^\\s*~~~');
  for (const line of lines) {
    if (fence.test(line)) { inFence = !inFence; output.push(line); continue; }
    if (!inFence && /^(import|export)\s/.test(line)) continue;
    if (!inFence && /^\s*<\/?(?:Tabs|TabItem|div|details|summary)\b[^>]*>\s*$/.test(line)) continue;
    if (!inFence && /^\s*<(?:[A-Z][A-Za-z0-9]*|[a-z]+)(?:\s[^>]*)?\/?>\s*$/.test(line)) continue;
    if (!inFence && /^\s*:::\s*(?:note|tip|info|warning|danger)?\s*$/.test(line)) continue;
    output.push(line);
  }
  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
function routeForHtml(relativePath) {
  let route = '/' + relativePath.split(path.sep).join('/');
  route = route.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  return route === '/index' ? '/' : route;
}
async function walkHtml(directory) {
  const entries = await fs.promises.readdir(directory, {withFileTypes: true});
  const files = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walkHtml(full));
    else if (entry.isFile() && entry.name.endsWith('.html')) files.push(full);
  }
  return files;
}
module.exports = function llmsDocsPlugin(context) {
  let documents = [];
  return {
    name: 'llms-docs',
    async allContentLoaded({allContent}) {
      const docsPlugin = allContent['docusaurus-plugin-content-docs'].default;
      documents = docsPlugin.loadedVersions.flatMap((version) => version.docs).map((doc) => ({
        id: doc.id, title: doc.title, description: doc.description || '',
        permalink: doc.permalink,
        sourcePath: path.join(context.siteDir, doc.source.replace(/^@site\//, '')),
      }));
    },
    async postBuild({outDir}) {
      const baseUrl = context.siteConfig.baseUrl || '/';
      const prefix = baseUrl.replace(/\/?$/, '/');
      const entries = [];
      for (const doc of documents) {
        const raw = await fs.promises.readFile(doc.sourcePath, 'utf8');
        const markdown = cleanMarkdown(raw);
        const title = doc.title || doc.id;
        const description = doc.description ? '\n\n' + doc.description + '\n' : '\n';
        const page = markdown.startsWith('# ') ? markdown : '# ' + title + description + '\n' + markdown;
        const route = doc.permalink.replace(/\/$/, '') || '/';
        const outputPath = path.join(outDir, route.replace(/^\/+/, '') + '.md');
        await fs.promises.mkdir(path.dirname(outputPath), {recursive: true});
        await fs.promises.writeFile(outputPath, page, 'utf8');
        entries.push({title, description: doc.description, route, markdownRoute: route + '.md'});
      }
      entries.sort((a, b) => a.route.localeCompare(b.route));
      const llms = [
        '# Refract documentation', '',
        '> Refract is a reactive, composable JavaScript framework for building user interfaces.', '',
        'This file indexes the complete documentation. Each page is also available as a Markdown file for AI agents and other text-based clients.', '',
        '## Documentation pages', '',
        ...entries.map((entry) => '- [' + entry.title + '](' + prefix + entry.route.replace(/^\/+/, '') + ') — [Markdown](' + prefix + entry.markdownRoute.replace(/^\/+/, '') + ')' + (entry.description ? ': ' + entry.description : '')),
        '', '## Usage notes', '',
        '- Prefer the Markdown links when retrieving documentation for language models or automated tools.',
        '- Follow links between pages for additional context.',
        '- The documentation describes Refract 1.4; check the changelog for release-specific changes.', '',
      ].join('\n');
      await fs.promises.writeFile(path.join(outDir, 'llms.txt'), llms, 'utf8');
      const htmlFiles = await walkHtml(outDir);
      const docByRoute = new Map(entries.map((entry) => [entry.route.replace(/\/$/, '') || '/', entry]));
      for (const file of htmlFiles) {
        const route = routeForHtml(path.relative(outDir, file)).replace(/\/$/, '') || '/';
        const doc = docByRoute.get(route);
        const links = ['<link rel="alternate" type="text/plain" title="LLM documentation index" href="' + prefix + 'llms.txt">'];
        if (doc) links.push('<link rel="alternate" type="text/markdown" title="Markdown version" href="' + prefix + doc.markdownRoute.replace(/^\/+/, '') + '">');
        let html = await fs.promises.readFile(file, 'utf8');
        if (!html.includes('LLM documentation index')) {
          html = html.replace(/<\/head>/i, '  ' + links.join('\n  ') + '\n</head>');
          await fs.promises.writeFile(file, html, 'utf8');
        }
      }
      console.log('Generated llms.txt, ' + entries.length + ' Markdown pages, and discovery links in ' + htmlFiles.length + ' HTML pages.');
    },
  };
};
