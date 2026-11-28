import { describe, expect, it } from 'vitest'
import { markdownInlineToHtml, markdownToHtml } from './markdown'

// 与 Ethan 截图同形态的 agy 答案（金价汇总）：### 分节、** 加粗、* 列表、> 引用
const SAMPLE = [
  '# 今日金价',
  '',
  '截至 **2026年11月29日**（今日为周日）：',
  '',
  '### 一、国际金价',
  '* **伦敦现货黄金（XAU/USD）**：约 **3652 美元/盎司**',
  '* **COMEX 黄金期货**：收盘约 **3681 美元/盎司**',
  '',
  '> **提示**：品牌金店线下实际售价会因地区、促销活动有所不同。',
].join('\n')

describe('markdownToHtml（v0.1.537）', () => {
  it('标题/加粗/列表/引用都转成元素，渲染后文本里不再有裸符号', () => {
    const html = markdownToHtml(SAMPLE)
    expect(html).toContain('<h1>')
    expect(html).toContain('<h3>')
    expect(html).toContain('<strong>')
    expect(html).toContain('<li>')
    expect(html).toContain('<blockquote>')
    const textOnly = html.replace(/<[^>]+>/g, '')
    expect(textOnly).not.toContain('###')
    expect(textOnly).not.toContain('**')
    expect(textOnly).toContain('伦敦现货黄金')
  })

  it('不完整的 Markdown（轮询中的半成品）不抛错、已成形的部分照常渲染', () => {
    expect(() => markdownToHtml('## 标题\n\n**未闭合的加粗')).not.toThrow()
    expect(markdownToHtml('## 标题\n\n**未闭合的加粗')).toContain('<h2>')
    expect(markdownToHtml('写到一半 *')).toBeTruthy()
  })

  it('空输入回空串（组件层据此回落纯文本）', () => {
    expect(markdownToHtml('')).toBe('')
  })
})

describe('markdownInlineToHtml（v0.1.537）', () => {
  it('只出行内元素、不产生块级元素（审查要点保持单行布局）', () => {
    const html = markdownInlineToHtml('要点 **加粗** 与 `代码`')
    expect(html).toContain('<strong>')
    expect(html).toContain('<code>')
    expect(html).not.toContain('<p>')
    expect(html).not.toContain('<div')
  })
})
