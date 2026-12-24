import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// 定稿参考图的测量拓扑：5 节点（上、左、中右、最右、下）+ 6 条直连边。
// 坐标已按参考图轮廓等比归一化到 36×36 viewBox（水平边距 3，垂直居中）。
const CANONICAL_NODES = [
  [15.46, 8.41, 2.45], // top
  [5.46, 16.79, 2.46], // left
  [22.93, 17.07, 2.47], // midright
  [30.53, 19.01, 2.47], // rightmost
  [15.69, 27.52, 2.53], // bottom
]
const CANONICAL_EDGES = [[0, 1], [0, 2], [1, 4], [2, 4], [2, 3], [4, 3]]
const CANONICAL_STROKE = 1.17
const BRAND_COLOR = '#0d9488'
const TOL = 0.06

function parseShapes(text) {
  const circles = [...text.matchAll(/<circle\s+cx="([-\d.]+)"\s+cy="([-\d.]+)"\s+r="([-\d.]+)"/g)]
    .map(m => ({ cx: +m[1], cy: +m[2], r: +m[3] }))
  const lines = [...text.matchAll(/<line\s+x1="([-\d.]+)"\s+y1="([-\d.]+)"\s+x2="([-\d.]+)"\s+y2="([-\d.]+)"/g)]
    .map(m => ({ x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4] }))
  return { circles, lines }
}

function canonicalPairSet() {
  const key = (a, b) => {
    const ka = `${a[0]},${a[1]}`
    const kb = `${b[0]},${b[1]}`
    return [ka, kb].sort().join(' -> ')
  }
  return new Set(CANONICAL_EDGES.map(([i, j]) => key(CANONICAL_NODES[i], CANONICAL_NODES[j])))
}

function topologyFromShapes({ circles, lines }) {
  const key = (a, b) => {
    const ka = `${a.cx ?? a.x1},${a.cy ?? a.y1}`
    const kb = `${b.cx ?? b.x1},${b.cy ?? b.y1}`
    return [ka, kb].sort().join(' -> ')
  }
  const near = (x, y, n) => Math.abs(x - n.cx) <= TOL && Math.abs(y - n.cy) <= TOL
  return new Set(lines.map(line => {
    const starts = circles.filter(c => near(line.x1, line.y1, c))
    const ends = circles.filter(c => near(line.x2, line.y2, c))
    assert.equal(starts.length, 1, `边起点 (${line.x1},${line.y1}) 必须恰好命中一个节点`)
    assert.equal(ends.length, 1, `边终点 (${line.x2},${line.y2}) 必须恰好命中一个节点`)
    return key(starts[0], ends[0])
  }))
}

function assertTopologyMatches(text, label) {
  const shapes = parseShapes(text)
  assert.equal(shapes.circles.length, 5, `${label} 必须有 5 个节点`)
  assert.equal(shapes.lines.length, 6, `${label} 必须有 6 条边`)
  assert.deepEqual(topologyFromShapes(shapes), canonicalPairSet(), `${label} 拓扑必须与定稿一致`)
  return shapes
}

test('icon.svg 是 36×36 自包含定稿图标：5 节点 6 边、品牌青绿、无背景瓦片与禁用元素', () => {
  const iconPath = path.join(ROOT, 'icon.svg')
  const text = read('icon.svg')
  const stat = fs.statSync(iconPath)
  assert.ok(stat.size <= 256 * 1024, 'icon.svg 必须 ≤256 KiB')
  assert.match(text, /viewBox="0 0 36 36"/, 'icon.svg 必须使用 36×36 viewBox')
  assert.match(text, /width="36"/)
  assert.match(text, /height="36"/)
  for (const forbidden of ['<rect', '<style', '<script', '<image', 'foreignObject', 'gradient', 'filter', 'shadow', 'opacity']) {
    assert.ok(!text.includes(forbidden), `icon.svg 不得包含 ${forbidden}`)
  }
  const shapes = assertTopologyMatches(text, 'icon.svg')
  assert.match(text, /fill="#0d9488"/i, 'icon.svg 节点必须使用品牌青绿 #0d9488')
  assert.match(text, /stroke="#0d9488"/i, 'icon.svg 连线必须使用品牌青绿 #0d9488')
  for (const c of shapes.circles) assert.ok(c.r >= 2.2 && c.r <= 2.8, '节点半径比例必须接近参考图')
  const radii = shapes.circles.map(c => c.r)
  assert.ok(Math.max(...radii) / Math.min(...radii) <= 1.1, '节点必须保持参考图的不等大比例（底部略大）')
  const strokeMatch = /stroke-width="([-\d.]+)"/.exec(text)
  assert.ok(strokeMatch, 'icon.svg 必须声明线宽')
  const stroke = +strokeMatch[1]
  assert.ok(Math.abs(stroke - CANONICAL_STROKE) <= 0.05, `线宽应约为 ${CANONICAL_STROKE}，实际 ${stroke}`)
  assert.ok(stroke / (2 * Math.min(...radii)) >= 0.18 && stroke / (2 * Math.min(...radii)) <= 0.3, '线宽与节点直径比例必须接近参考图')
  const xs = shapes.circles.flatMap(c => [c.cx - c.r, c.cx + c.r])
  const ys = shapes.circles.flatMap(c => [c.cy - c.r, c.cy + c.r])
  const left = Math.min(...xs), right = 36 - Math.max(...xs)
  const top = Math.min(...ys), bottom = 36 - Math.max(...ys)
  assert.ok(left >= 2.5 && right >= 2.5 && top >= 2.5 && bottom >= 2.5, '图形必须保留合理边距')
  assert.ok(Math.abs(left - right) <= 0.2, '图形必须水平居中')
  assert.ok(Math.abs(top - bottom) <= 0.3, '图形必须垂直居中')
})

test('package.json 的 ./icon 导出指向存在的 icon.svg', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.ok(pkg.files.includes('icon.svg'), 'files 必须包含 icon.svg')
  assert.ok(fs.existsSync(path.join(ROOT, 'icon.svg')))
})

test('client.js 侧边栏图标与定稿拓扑一致且跟随 currentColor', () => {
  const text = read('client.js')
  assert.ok(text.includes('const DWM_ICON_NODES'), 'client.js 必须定义共享节点几何 DWM_ICON_NODES')
  assert.ok(text.includes('const DWM_ICON_EDGES'), 'client.js 必须定义共享边几何 DWM_ICON_EDGES')
  const nodesLiteral = /const DWM_ICON_NODES = (\[[\s\S]*?\n\s*\])/.exec(text)
  const edgesLiteral = /const DWM_ICON_EDGES = (\[[\s\S]*?\n\s*\])/.exec(text)
  assert.ok(nodesLiteral && edgesLiteral, '无法解析 DWM_ICON_NODES / DWM_ICON_EDGES')
  const strip = literal => JSON.parse(literal.replace(/\s+/g, ' ').replace(/,\s*\]/g, ']'))
  const nodes = strip(nodesLiteral[1])
  const edges = strip(edgesLiteral[1])
  for (let i = 0; i < 5; i++) {
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(nodes[i][k] - CANONICAL_NODES[i][k]) <= 0.005, `节点 ${i} 第 ${k} 维与定稿不一致`)
    }
  }
  const edgeKeys = new Set(edges.map(([i, j]) => [i, j].sort((a, b) => a - b).join(',')))
  const canonKeys = new Set(CANONICAL_EDGES.map(([i, j]) => [i, j].sort((a, b) => a - b).join(',')))
  assert.deepEqual(edgeKeys, canonKeys, 'client.js 边集合必须与定稿一致')
  assert.match(text, /viewBox: '0 0 36 36'/, '侧边栏图标必须使用 36×36 viewBox')
  assert.ok(text.includes("h('circle'") && text.includes("h('line'"), '侧边栏图标必须渲染 circle 与 line')
  assert.ok(!text.includes('#0d9488'), '侧边栏图标必须跟随 currentColor，不得写死颜色')
  const iconFn = /function DevWorkerMeshIcon\([\s\S]*?\n    \}/.exec(text)
  assert.ok(iconFn, '必须存在 DevWorkerMeshIcon 函数')
  assert.ok(iconFn[0].includes('currentColor'), 'DevWorkerMeshIcon 必须使用 currentColor')
  assert.match(iconFn[0], /strokeWidth:\s*1\.8/, '侧边栏在 16px 下必须用 1.8 线宽做光学补偿')
})

test('设置弹窗分区图标注册为同 id 的 DevWorkerMeshIcon，而不是默认齿轮', () => {
  const text = read('client.js')
  const section = /ctx\.slots\.inject\('settings\.section', \(\) => ctx\.slots\.register\(\{[^}]*?id: 'dsh-dev-worker-mesh'[^}]*?\}, View\)\)/.exec(text)
  assert.ok(section, '必须仍注册 settings.section 内容节点')
  const icon = /ctx\.slots\.inject\('settings\.section\.icon', \(\) => ctx\.slots\.register\(\{[^}]*?name: 'settings\.section\.icon',[^}]*?id: 'dsh-dev-worker-mesh',[^}]*?\}, DevWorkerMeshIcon\)\)/.exec(text)
  assert.ok(icon, 'settings.section.icon 必须以相同 id 注册 DevWorkerMeshIcon，覆盖设置弹窗的默认齿轮')
})

test('task-center 品牌标与定稿拓扑一致：无渐变瓦片、使用品牌青绿', () => {
  const html = read('lib/web/task-center.html')
  const mark = /<span class="brand-mark"[^>]*>([\s\S]*?)<\/span>/.exec(html)
  assert.ok(mark, 'task-center.html 必须包含 brand-mark 标记')
  assert.match(mark[0], /aria-hidden="true"/)
  const shapes = assertTopologyMatches(mark[1], 'task-center brand-mark')
  assert.match(mark[1], /viewBox="0 0 36 36"/)
  assert.match(mark[1], /currentColor/, 'brand-mark SVG 必须使用 currentColor 承接页面颜色')
  const css = read('lib/web/task-center.css').toLowerCase()
  const rule = /\.brand-mark\{([^}]*)\}/.exec(css)
  assert.ok(rule, 'task-center.css 必须定义 .brand-mark')
  assert.match(rule[1], /color:\s*#0d9488/, '.brand-mark 必须使用品牌青绿 #0d9488')
  assert.match(rule[1], /width:\s*24px/)
  assert.match(rule[1], /height:\s*24px/)
  assert.ok(!rule[1].includes('gradient'), '.brand-mark 不得使用渐变背景')
  assert.ok(!rule[1].includes('box-shadow'), '.brand-mark 不得使用阴影')
  assert.ok(!css.includes('.brand-mark::before') && !css.includes('.brand-mark::after'), '.brand-mark 不得保留旧的伪元素自绘标记')
})
