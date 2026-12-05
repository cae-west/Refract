/**
 * Makes the docs easy for AI agents and other tools to read.
 *
 * At build time this plugin:
 * - writes a Markdown copy of every doc page next to its HTML, at the same URL
 *   plus `.md` (for example `/docs/api/derive` → `/docs/api/derive.md`). The
 *   homepage is a landing page rather than documentation, so it has no copy.
 * - writes `/llms.txt` (an index of every page, following https://llmstxt.org)
 *   and `/llms-full.txt` (every page in one file)
 * - adds a short pointer to `llms.txt` at the top of every HTML page
 *
 * The Markdown copies are converted from the doc sources: MDX imports and
 * wrapper elements are removed, tabs become labeled sections, admonitions
 * become blockquotes, and links point to the other pages' `.md` URLs.
 */
const fs = require('fs');
const path = require('path');

/** Pages left out of llms.txt and the Markdown copies. */
const EXCLUDE = new Set([]);

/** Remove YAML front matter. */
function stripFrontMatter(raw) {
  return raw.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
}

/**
 * Convert MDX-only syntax to plain Markdown. Lines inside fenced code blocks
 * are copied unchanged.
 */
function mdxToMarkdown(source, rewriteLink) {
  const out = [];
  let fence = null; // the fence marker of the open code block, if any
  let admonition = null; // { quote: true } while inside :::type ... :::
  let tabIndent = null; // indentation of the current <TabItem>, if any

  const push = (line) => out.push(admonition ? (line ? `> ${line}` : '>') : line);

  for (let line of source.split('\n')) {
    // Content inside <TabItem> is indented for readability; undo that.
    if (tabIndent !== null && line.startsWith(tabIndent)) {
      line = line.slice(tabIndent.length);
    }

    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      push(line);
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      // Show a code block's file name as text, as the website does, since many
      // Markdown readers ignore titles in the fence's info string.
      const title = /\btitle="([^"]+)"/.exec(line);
      if (title) {
        push(`File: \`${title[1]}\``);
        push('');
      }
      push(line);
      continue;
    }

    if (/^import\s.+from\s.+;?\s*$/.test(line)) continue;
    if (/^\s*<\/?(Tabs|div)(\s[^>]*)?>\s*$/.test(line)) continue;

    const tabItem = /^(\s*)<TabItem\b[^>]*\blabel="([^"]+)"[^>]*>\s*$/.exec(line);
    if (tabItem) {
      tabIndent = tabItem[1] + '  ';
      push(`**${tabItem[2]}:**`);
      continue;
    }
    if (/^\s*<\/TabItem>\s*$/.test(line)) {
      tabIndent = null;
      continue;
    }

    const admonitionOpen = /^:::(\w+)(?:\[(.*)\])?\s*$/.exec(line);
    if (admonitionOpen) {
      const type = admonitionOpen[1];
      const label = type[0].toUpperCase() + type.slice(1);
      out.push(`> **${label}${admonitionOpen[2] ? `: ${admonitionOpen[2]}` : ''}**`);
      out.push('>');
      admonition = {quote: true};
      continue;
    }
    if (admonition && /^:::\s*$/.test(line)) {
      // Drop a trailing empty quote line before closing.
      while (out.length && out[out.length - 1] === '>') out.pop();
      admonition = null;
      continue;
    }

    push(rewriteLinks(line, rewriteLink));
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/**
 * Rewrite Markdown link targets. Code spans are matched first and left alone,
 * so link-like text inside `code` isn't touched, while link text that contains
 * code (such as [`derive()`](./derive.md)) is still recognized as a link.
 */
function rewriteLinks(line, rewriteLink) {
  return line.replace(
    /`[^`]*`|(!?)\[((?:[^\]`]|`[^`]*`)*)\]\(([^)\s]+)\)/g,
    (all, bang, text, href) => (href === undefined || bang ? all : `[${text}](${rewriteLink(href)})`),
  );
}

module.exports = function llmsTxtPlugin(context) {
  const {siteConfig, siteDir} = context;
  const site = siteConfig.url.replace(/\/$/, '');
  const baseUrl = siteConfig.baseUrl;
  const abs = (p) => site + p; // p already includes baseUrl
  const llmsTxtUrl = abs(`${baseUrl}llms.txt`);

  /** Absolute URL of a page's Markdown copy, from its permalink. */
  const mdUrlFor = (permalink) => abs(`${permalink.replace(/\/$/, '') || baseUrl.replace(/\/$/, '')}.md`);

  let pages = [];
  let sidebars = {};

  return {
    name: 'llms-txt',

    async allContentLoaded({allContent}) {
      const docsContent = allContent['docusaurus-plugin-content-docs']?.default;
      const version = docsContent?.loadedVersions?.[0];
      if (!version) return;
      sidebars = version.sidebars ?? {};
      pages = version.docs
        .filter((doc) => !EXCLUDE.has(doc.id) && !doc.unlisted && !doc.draft)
        .map((doc) => ({
          id: doc.id,
          title: doc.title,
          description: doc.description,
          permalink: doc.permalink,
          sourcePath: path.join(siteDir, doc.source.replace(/^@site\//, '')),
        }));
    },

    injectHtmlTags() {
      // A pointer for agents that read the HTML. It is hidden from sighted users
      // and screen readers, and placed first in <body> so tools find it early.
      return {
        preBodyTags: [
          {
            tagName: 'div',
            attributes: {
              'aria-hidden': 'true',
              style: 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap',
            },
            innerHTML: `For AI agents: an index of these docs is at ${llmsTxtUrl}, and each page is available as Markdown by adding .md to its URL.`,
          },
        ],
      };
    },

    async postBuild({outDir}) {
      if (!pages.length) return;

      const bySource = new Map(pages.map((p) => [p.sourcePath, p]));
      const byPermalink = new Map(pages.map((p) => [p.permalink.replace(/\/$/, ''), p]));
      const directive = `> For the complete documentation index, see [llms.txt](${llmsTxtUrl}). Every page is also available as Markdown by adding \`.md\` to its URL.`;

      /** Turn a link from a doc into an absolute URL, using .md for doc pages. */
      const linkRewriter = (fromSource) => (href) => {
        if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return href;
        const [target, hash = ''] = href.split(/(?=#)/);
        if (/\.mdx?$/.test(target) && !target.startsWith('/')) {
          const doc = bySource.get(path.resolve(path.dirname(fromSource), target));
          if (doc) return mdUrlFor(doc.permalink) + hash;
        }
        const sitePath = target.startsWith('/')
          ? (target.startsWith(baseUrl) ? target : baseUrl + target.slice(1)).replace(/\/$/, '')
          : null;
        if (sitePath && byPermalink.has(sitePath)) return mdUrlFor(byPermalink.get(sitePath).permalink) + hash;
        if (sitePath) return abs(sitePath) + hash;
        return href;
      };

      // 1. A Markdown copy of each doc.
      const markdownById = new Map();
      for (const page of pages) {
        let body = mdxToMarkdown(stripFrontMatter(fs.readFileSync(page.sourcePath, 'utf8')), linkRewriter(page.sourcePath));
        let heading = `# ${page.title}`;
        const h1 = /^# .+\n/.exec(body);
        if (h1) {
          heading = h1[0].trim();
          body = body.slice(h1[0].length).replace(/^\n+/, '');
        }
        const md = `${heading}\n\n${directive}\n\n${body}`;
        markdownById.set(page.id, md);

        const rel = page.permalink.slice(baseUrl.length).replace(/\/$/, '');
        const file = path.join(outDir, `${rel || 'index'}.md`);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, md);
      }

      // 2. llms.txt, grouped like the sidebars.
      const pageById = new Map(pages.map((p) => [p.id, p]));
      const listed = new Set();
      const entry = (p) => {
        listed.add(p.id);
        return `- [${p.title}](${mdUrlFor(p.permalink)})${p.description ? `: ${p.description}` : ''}`;
      };
      const SIDEBAR_TITLES = {learn: 'Learn', guides: 'Guides', api: 'API reference'};
      const sections = [];
      const walk = (items, heading, level) => {
        const lines = [];
        const sub = [];
        for (const item of items) {
          if (item.type === 'doc' && pageById.has(item.id)) lines.push(entry(pageById.get(item.id)));
          else if (item.type === 'category') sub.push(item);
        }
        if (lines.length) sections.push(`${'#'.repeat(level)} ${heading}\n\n${lines.join('\n')}`);
        else sections.push(`${'#'.repeat(level)} ${heading}`);
        for (const cat of sub) walk(cat.items, cat.label, level + 1);
      };
      for (const [name, items] of Object.entries(sidebars)) {
        walk(items, SIDEBAR_TITLES[name] ?? name, 2);
      }
      const unlisted = pages.filter((p) => !listed.has(p.id));
      if (unlisted.length) sections.push(`## Other pages\n\n${unlisted.map(entry).join('\n')}`);

      const llmsTxt = [
        `# ${siteConfig.title}`,
        `> ${siteConfig.tagline}`,
        `These are the docs for Refract 1.4. Each link below points to the Markdown version of a page. The same pages are on the website at the same URL without \`.md\`. For all pages in a single file, see [llms-full.txt](${abs(`${baseUrl}llms-full.txt`)}).`,
        ...sections,
      ].join('\n\n');
      fs.writeFileSync(path.join(outDir, 'llms.txt'), llmsTxt + '\n');

      // 3. llms-full.txt: every page, in llms.txt order.
      const order = [...listed, ...unlisted.map((p) => p.id)];
      const full = order
        .map((id) => markdownById.get(id).replace(`${directive}\n\n`, ''))
        .map((md, i) => `<!-- Source: ${mdUrlFor(pageById.get(order[i]).permalink)} -->\n\n${md}`)
        .join('\n---\n\n');
      fs.writeFileSync(
        path.join(outDir, 'llms-full.txt'),
        `# ${siteConfig.title} documentation\n\n> ${siteConfig.tagline}\n\n${full}`,
      );
    },
  };
};
