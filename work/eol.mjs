/* work/eol.mjs —— 换行规范化单一事实源（CRLF / LF 工作区中立，Node 18+，零依赖）
 *
 * 背景：仓库 core.autocrlf=true，工作区文本为 CRLF；构建/校验脚本内的锚点与生成内容以 LF
 * 拼写。若直接拿 LF 字符串去匹配 CRLF 文本，命中数为 0（补丁锚点）或逐字节比对恒不等
 * （内联样例 / SDG 快照）。此处提供唯一的一套规范化：读入即 toLf，比对前双边 toLf，
 * 产物写出前按源文件风格 toEol 还原。
 *
 * 规则：\r\n 与孤立 \r 一律视为换行（统一为 \n）；不改动其他任何字节；
 * 归一化只影响换行维度，比对仍是全文逐字节，未放宽强度。
 */

/** 任意换行风格 → LF（CRLF / 孤立 CR 均归一为 \n） */
export const toLf = (text) => String(text).replace(/\r\n?/g, '\n');

/** 检测文本换行风格：出现过 CRLF 即视为 CRLF 工作区，否则 LF */
export const detectEol = (text) => (/\r\n/.test(String(text)) ? '\r\n' : '\n');

/** LF 文本 → 指定换行风格（eol 为 '\r\n' 时逐行还原） */
export const toEol = (text, eol) => (eol === '\r\n' ? String(text).replace(/\n/g, '\r\n') : String(text));

/** 换行不敏感的字节等价判定：仅统一换行后全文相等 */
export const sameText = (a, b) => toLf(a) === toLf(b);
