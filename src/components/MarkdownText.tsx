import { memo, useMemo } from 'react'
import DOMPurify from 'dompurify'
import { markdownInlineToHtml, markdownToHtml } from '../core/markdown'

/** v0.1.537：Markdown 渲染组件（Agent 工作台任务答案等模型产出文本用）。
 * marked 转换 + DOMPurify 消毒后才进 DOM：Agent 输出属不可信文本（可能
 * 夹带它抓来的网页内容），绝不裸塞 HTML。转换/消毒异常时回落纯文本直出
 * （pre-wrap），半成品与异常输入都不白屏、不报错。 */
export const MarkdownText = memo(function MarkdownText({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => {
    const raw = markdownToHtml(text ?? '')
    if (!raw) return ''
    try { return DOMPurify.sanitize(raw) } catch { return '' }
  }, [text])
  if (!html) {
    return <div className={className} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{text}</div>
  }
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />
})

/** 行内版：只渲染加粗/代码/链接等行内标记、不产生块级元素，给审查要点
 * 这类一行式摘要用——保持原有单行布局，只去掉裸露的 Markdown 符号。 */
export const MarkdownInline = memo(function MarkdownInline({ text }: { text: string }) {
  const html = useMemo(() => {
    const raw = markdownInlineToHtml(text ?? '')
    if (!raw) return ''
    try { return DOMPurify.sanitize(raw) } catch { return '' }
  }, [text])
  if (!html) return <>{text}</>
  return <span dangerouslySetInnerHTML={{ __html: html }} />
})
