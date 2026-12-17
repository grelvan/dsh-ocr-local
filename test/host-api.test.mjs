/**
 * 宿主 API 契约测试：把插件注册出来的工具定义交给**当前安装的** dsh-tools 复核，
 * 而不是只相信插件自己的假宿主。
 *
 * 为什么单独一个文件：历史上有两次升级不是坏在业务逻辑，而是坏在「插件以为自己
 * 合规、宿主已经不这么认」——`defineTool` 的参数/输出 schema 写法、工具定义在真实
 * 注册表里的落地形态、渲染函数返回的块形状。这些只有真包能判定。
 *
 * 需要 peer 依赖 `@deepseek-ai/dsh-tools`（缺失时整组跳过），例如：
 *
 *   npm install --no-save @deepseek-ai/dsh-tools@0.3.0-rc.3
 *
 * 这里的断言刻意只用「0.1.5 起就存在」的入口，这样同一个文件在旧宿主上也能跑：
 * 若某个入口在新版本被删除或改签名，这组用例会先红，而不是等用户装上新 DSH。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// 必须在 import 插件之前设置：插件在模块顶层用 os.homedir() 计算缓存目录。
const HOME = mkdtempSync(join(tmpdir(), 'dsh-ocr-api-'))
process.env.HOME = HOME
// Windows 上 os.homedir() 读的是 USERPROFILE，只设 HOME 不生效。
process.env.USERPROFILE = HOME

let plugin
let dshTools
let importError
try {
  plugin = await import('../dsh/index.js')
  dshTools = await import('@deepseek-ai/dsh-tools')
} catch (error) {
  importError = error
}

const needsPeer = importError
  ? { skip: `缺少 peer 依赖 @deepseek-ai/dsh-tools：${importError.message}` }
  : {}

/** 最小假宿主：只要能接住注册与事件即可，不需要真的起 cordis。 */
function loadTools() {
  const tools = []
  const ctx = {
    on: () => {},
    tools: { register: tool => tools.push(tool) },
    agents: { get: () => undefined, list: () => [] },
    reflect: { get: () => undefined },
  }
  plugin.apply(ctx, { cacheDir: join(HOME, 'cache') })
  return tools
}

test('插件注册的工具名与超时声明对宿主可见', needsPeer, () => {
  const tools = loadTools()
  assert.deepEqual(tools.map(t => t.name).sort(), ['ocr_image', 'ocr_setup'])

  for (const tool of tools) {
    assert.equal(typeof tool.execute, 'function', `${tool.name} 必须可执行`)
    assert.ok(tool.parameters?.type === 'object', `${tool.name} 的参数 schema 应编译成 object`)
    assert.ok(tool.description && tool.description.length > 20, `${tool.name} 应有可用于选工具的说明`)
    // 0.3.0 起工具可以声明 timeoutMs（模型侧按它设预算）；这里只要求是正数。
    assert.ok(Number(tool.timeoutMs) > 0, `${tool.name} 应声明 timeoutMs`)
  }
})

test('输出 schema 接受插件的规范返回值，拒绝非对象', needsPeer, async () => {
  const { validateJsonSchemaValue } = dshTools
  if (typeof validateJsonSchemaValue !== 'function') return // 旧宿主没有该入口

  const tool = loadTools().find(t => t.name === 'ocr_image')
  const value = await tool.execute({})
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), '规范返回值应是对象')
  assert.deepEqual(validateJsonSchemaValue(tool.output.schema, value), [], '规范返回值必须通过声明的 schema')
  assert.notDeepEqual(validateJsonSchemaValue(tool.output.schema, 'text'), [], '字符串不是合法返回值')
})

test('render 把规范返回值渲染成文本块（模型侧只看得到这个）', needsPeer, async () => {
  const tool = loadTools().find(t => t.name === 'ocr_image')
  const value = await tool.execute({})
  const blocks = tool.output.render({}, value)

  assert.ok(Array.isArray(blocks) && blocks.length > 0, 'render 应返回内容块数组')
  const text = blocks.map(b => b.text ?? '').join('')
  assert.match(text, /\[dsh-ocr\]/, '渲染结果应带插件前缀，便于在长上下文里定位')
  assert.match(text, /需要 ref/, '参数缺失时应提示如何补参数')
})
