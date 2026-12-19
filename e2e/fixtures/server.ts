/**
 * 本地 HTTPS 假站点：一个端口按 Host 头分发。
 * 浏览器用 --host-resolver-rules 把所有域名映射到这里，测试全程离线。
 */
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import selfsigned from 'selfsigned'

/** 保留 TLD（.test）上的探针域名：映射失效时只会解析失败，不会访问外网 */
export const CANARY_HOST = 'canary.signaltrail.test'

export interface FakeServer {
  port: number
  /** 收到的请求（host + path），用来确认流量确实到了本地 */
  requests: string[]
  close(): Promise<void>
}

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`

function serp(q: string): string {
  const esc = q.replace(/[<>&"]/g, '')
  return page(
    `${esc} - Google 搜索`,
    `<h1>Results for ${esc}</h1>
<a id="r-same" href="https://www.example-a.com/">Example A (same tab)</a><br>
<a id="r-blank" href="https://www.example-b.com/" target="_blank">Example B (new tab)</a><br>
<a id="r-d" href="https://www.example-d.com/">Example D (same tab)</a><br>
<a id="r-redirect" href="/url?q=https://www.example-f.com/landing">Example F (via /url)</a>`,
  )
}

/** sim.3ue.co 的 hash 路由（与真实站点同形） */
export const SIM = {
  origin: 'https://sim.3ue.co',
  keywordHash:
    '#/digitalsuite/acquisition/findkeywords/keyword-generator-tool/999/28d?searchEngine=google&keyword=ai%20video%20generator&webSource=Total&isWWW=*&tab=phraseMatch',
  siteOverviewHash: (key: string) =>
    `#/digitalsuite/websiteanalysis/overview/website-performance/-/999/28d?webSource=Total&key=${key}`,
  siteTrafficHash: (key: string) => `#/digitalsuite/websiteanalysis/traffic-channels/-/999/28d?key=${key}`,
}

const SITES: Record<string, Record<string, string>> = {
  'www.example-a.com': {
    '/': page('Example A Home', '<a id="to-b" href="https://www.example-b.com/">B</a>'),
  },
  'www.example-b.com': {
    '/': page(
      'Example B Home',
      '<a id="same-site" href="/about">About</a><br><a id="to-c" href="https://www.example-c.com/page">C</a>',
    ),
    '/about': page('About Example B', '<a id="to-c" href="https://www.example-c.com/page">C</a>'),
  },
  'www.example-c.com': { '/page': page('Example C Page', '<p>C</p>') },
  'www.example-d.com': { '/': page('Example D Home', '<p>D</p>') },
  'www.example-e.com': { '/': page('Example E Home', '<p>E</p>') },
  'www.example-f.com': { '/landing': page('Example F Landing', '<p>F</p>') },
  'www.example-g.com': { '/': page('Example G Home', '<p>G</p>') },
  'www.example-h.com': { '/': page('Example H Home', '<p>H</p>') },
  'www.example-i.com': { '/': page('Example I Home', '<p>I</p>') },
  'www.example-j.com': { '/': page('Example J Home', '<p>J</p>') },
  'www.example-k.com': { '/': page('Example K Home', '<p>K</p>') },
  // 假的 sim.3ue.co（Similarweb 镜像）：单页应用，路由在 # 后面，切换路由不请求服务器
  'sim.3ue.co': { '/': simApp(), '/search': page('Google - sim.3ue proxy', '<p>proxied results</p>') },
}

function simApp(): string {
  const a = (id: string, href: string, text: string, extra = '') => `<a id="${id}" href="${href}"${extra}>${text}</a><br>`
  return page(
    'Similarweb',
    `<h1 id="route"></h1>
${a('sim-kw', SIM.keywordHash, 'Keyword: ai video generator')}
${a('sim-g', SIM.siteOverviewHash('example-g.com'), 'example-g.com (leader)')}
${a('sim-g-traffic', SIM.siteTrafficHash('example-g.com'), 'example-g.com traffic channels')}
${a('sim-h', SIM.siteOverviewHash('example-h.com'), 'example-h.com (leader)')}
${a('sim-visit-h', 'https://www.example-h.com/', 'Visit example-h.com', ' target="_blank" rel="noopener"')}
<table id="kw-table">
  <thead><tr><th>关键词</th><th>搜索量</th><th>CPC</th><th>领先者</th></tr></thead>
  <tbody>
    <tr id="row-sora">
      <td><a class="kw-link" href="#/digitalsuite/acquisition/keywordanalysis/overview/999/28d?keyword=sora%20ai%20video%20generator">sora ai video generator</a></td>
      <td>12,400</td><td>1.85</td>
      <td><a class="leader" href="${SIM.siteOverviewHash('example-i.com')}">example-i.com</a></td>
    </tr>
  </tbody>
</table>

<!-- 与真实 sim.3ue 关键词生成器同构：按列渲染，单元格用 data-table-row 标行号，没有 <tr> -->
<div class="swReactTable-container" id="col-table">
  <div class="swReactTable-pinned">
    <div class="u-relative swReactTable-column">
${["veo video generator","runway ai video","kling ai video"].map((kw, i) => `      <div class="swReactTableCell swTable-cell" data-table-row="${i}" data-table-col="2" data-automation="table-cell" data-automation-column-key="keyword"><div class="swTable-keywordCell"><span class="search-keyword"><a id="col-kw-${i}" href="https://sim.3ue.co/#/digitalsuite/acquisition/keyword/organic/search/999/28d/keywordAnalysis_2?keyword=${encodeURIComponent(kw)}&amp;webSource=Total" class="swTable-content" target="_blank" rel="noopener noreferrer">${kw}</a></span><span class="link-buttons-container"><a href="https://sim.3ue.co/search?q=${encodeURIComponent(kw)}" target="_blank"><button>G</button></a></span></div></div>`).join(String.fromCharCode(10))}
    </div>
  </div>
  <div class="swReactTable-scrollable">
    <div class="u-relative swReactTable-column">
${[0,1,2].map((i) => `      <div class="swReactTableCell swTable-cell" data-table-row="${i}" data-table-col="3" data-automation-column-key="monthlyVolume"><div class="cell-innerText">60.3K</div></div>`).join(String.fromCharCode(10))}
    </div>
    <div class="u-relative swReactTable-unResizeColumn">
${["example-j.com","example-k.com","example-j.com"].map((d, i) => `      <div class="swReactTableCell swTable-cell" data-table-row="${i}" data-table-col="10" data-automation-column-key="leadingSite"><div class="InnerLinkContainer"><a id="col-lead-${i}" data-automation="core-website-cell-internal-link" target="_self" href="https://sim.3ue.co/${SIM.siteOverviewHash(d)}"><span class="core-website-cell--text-container">${d}</span></a><a id="col-out-${i}" class="ExternalLink link-out" href="https://www.${d}/" target="_blank"><svg viewBox="0 0 16 16" width="12" height="12"><path d="M2 2h12v12H2z"></path></svg></a></div></div>`).join(String.fromCharCode(10))}
    </div>
  </div>
</div>
<script>
  const render = () => {
    document.getElementById('route').textContent = location.hash
    document.title = 'Similarweb ' + location.hash.split('?')[0]
  }
  addEventListener('hashchange', render)
  render()
</script>`,
  )
}

export async function startServer(): Promise<FakeServer> {
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'signaltrail-e2e' }], {
    keySize: 2048,
    algorithm: 'sha256',
  })
  const requests: string[] = []
  const server = https.createServer({ key: pems.private, cert: pems.cert }, (req, res) => {
    const host = (req.headers.host ?? '').split(':')[0].toLowerCase()
    const url = new URL(req.url ?? '/', `https://${host}`)
    const send = (status: number, html: string) => {
      res.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-signaltrail-e2e': '1',
      })
      res.end(html)
    }
    requests.push(`${host}${url.pathname}`)
    if (host === CANARY_HOST) return send(200, page('canary', '<p id="canary">signaltrail-e2e</p>'))
    if (host === 'www.google.com') {
      if (url.pathname === '/search') return send(200, serp(url.searchParams.get('q') ?? ''))
      if (url.pathname === '/url') {
        // 模拟 Google 的跳转中间页：先提交 /url，再用客户端跳转到落地页
        const target = url.searchParams.get('q') ?? '/'
        return send(200, page('Redirecting', `<script>location.replace(${JSON.stringify(target)})</script>`))
      }
      return send(200, page('Google', '<p>home</p>'))
    }
    const html = SITES[host]?.[url.pathname]
    if (html) return send(200, html)
    send(404, page('Not found', `<p>${host}${url.pathname}</p>`))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
