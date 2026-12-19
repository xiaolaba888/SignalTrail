/** 关键词规范化：去首尾空格、合并空白、小写。单独成文件，内容脚本引用时不会带上 tldts。 */
export function normalizeQuery(q: string): string {
  return q.trim().replace(/\s+/g, ' ').toLowerCase()
}
