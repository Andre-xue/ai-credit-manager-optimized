// v0.1.537：Markdown → HTML 的纯转换层（marked），是「模型产出文本」的
// 统一渲染底座。组件层（components/MarkdownText）在此之上再过 DOMPurify
// 消毒才进 DOM——本模块只做语法转换、不做消毒，输出不要绕过组件直接
// 塞 innerHTML。
//
// 为什么引入库：盘点结论是 App 此前没有任何 Markdown 渲染（AI 助手聊天
// 气泡也是纯文本直出），无现成组件可复用，故引入轻量库 marked：同步
// 解析、体积小、不完整输入不抛错（未闭合的 ** 等按原文呈现）——流式/
// 轮询中的半成品答案也能容错显示，不闪烁不报错。
// breaks:true —— CLI 答案里单换行就是换行语义，按 <br> 呈现更贴原意。
import { marked } from 'marked'

marked.use({ gfm: true, breaks: true })

/** 整段 Markdown → HTML（块级元素）。异常回空串，组件层据此回落纯文本。 */
export function markdownToHtml(text: string): string {
  try {
    const out = marked.parse(text ?? '', { async: false })
    return typeof out === 'string' ? out : ''
  } catch { return '' }
}

/** 行内 Markdown → HTML（只加粗/斜体/代码/链接，不产生块级元素），给
 * 一行式摘要（如审查要点）用。异常回空串。 */
export function markdownInlineToHtml(text: string): string {
  try {
    const out = marked.parseInline(text ?? '', { async: false })
    return typeof out === 'string' ? out : ''
  } catch { return '' }
}
