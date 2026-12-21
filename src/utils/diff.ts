export type DiffOp = 'equal' | 'add' | 'remove'

export type DiffToken = {
  op: DiffOp
  value: string
}

export type LineDiffItem = {
  op: DiffOp
  text: string
  oldLine?: number
  newLine?: number
  /** 当行成对替换时附带词级内联差异 */
  wordTokens?: DiffToken[]
}

const MAX_DP_CELLS = 400_000

/** 通用 LCS 序列 Diff（超大输入时自动按块降级，避免 O(N*M) 卡顿） */
const diffSequence = (a: string[], b: string[]): DiffToken[] => {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1
  }
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const prefix: DiffToken[] = a.slice(0, start).map((value) => ({ op: 'equal', value }))
  const suffix: DiffToken[] = a.slice(endA).map((value) => ({ op: 'equal', value }))
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)

  if (midA.length === 0 && midB.length === 0) {
    return [...prefix, ...suffix]
  }
  if (midA.length === 0) {
    return [...prefix, ...midB.map((value): DiffToken => ({ op: 'add', value })), ...suffix]
  }
  if (midB.length === 0) {
    return [...prefix, ...midA.map((value): DiffToken => ({ op: 'remove', value })), ...suffix]
  }

  if (midA.length * midB.length > MAX_DP_CELLS) {
    return [
      ...prefix,
      ...midA.map((value): DiffToken => ({ op: 'remove', value })),
      ...midB.map((value): DiffToken => ({ op: 'add', value })),
      ...suffix,
    ]
  }

  const rows = midA.length + 1
  const cols = midB.length + 1
  const dp = new Int32Array(rows * cols)
  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      dp[i * cols + j] =
        midA[i] === midB[j]
          ? dp[(i + 1) * cols + (j + 1)] + 1
          : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)])
    }
  }

  const middle: DiffToken[] = []
  let i = 0
  let j = 0
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      middle.push({ op: 'equal', value: midA[i] })
      i += 1
      j += 1
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      middle.push({ op: 'remove', value: midA[i] })
      i += 1
    } else {
      middle.push({ op: 'add', value: midB[j] })
      j += 1
    }
  }
  while (i < midA.length) {
    middle.push({ op: 'remove', value: midA[i++] })
  }
  while (j < midB.length) {
    middle.push({ op: 'add', value: midB[j++] })
  }
  return [...prefix, ...middle, ...suffix]
}

/** 词级切分（兼容中文字、英文词、空白与标点） */
const tokenizeWords = (text: string): string[] =>
  text.match(/[\u4e00-\u9fff]|[^\s\u4e00-\u9fff]+|\s+/g) ?? []

export const diffWords = (before: string, after: string): DiffToken[] => {
  const raw = diffSequence(tokenizeWords(before), tokenizeWords(after))
  const merged: DiffToken[] = []
  for (const token of raw) {
    const prev = merged.at(-1)
    if (prev && prev.op === token.op) {
      prev.value += token.value
    } else {
      merged.push({ ...token })
    }
  }
  return merged
}

/** 行级 Diff + 相邻删改行的词级细粒度标注 */
export const diffLines = (before: string, after: string): LineDiffItem[] => {
  const aLines = before.replace(/\r\n/g, '\n').split('\n')
  const bLines = after.replace(/\r\n/g, '\n').split('\n')
  const ops = diffSequence(aLines, bLines)
  const items: LineDiffItem[] = []
  let oldLine = 1
  let newLine = 1
  for (const token of ops) {
    if (token.op === 'equal') {
      items.push({ op: 'equal', text: token.value, oldLine: oldLine++, newLine: newLine++ })
    } else if (token.op === 'remove') {
      items.push({ op: 'remove', text: token.value, oldLine: oldLine++ })
    } else {
      items.push({ op: 'add', text: token.value, newLine: newLine++ })
    }
  }
  // 为连续 remove + add 成对行附加词级差异
  let idx = 0
  while (idx < items.length) {
    if (items[idx].op !== 'remove') {
      idx += 1
      continue
    }
    const remStart = idx
    while (idx < items.length && items[idx].op === 'remove') {
      idx += 1
    }
    const addStart = idx
    while (idx < items.length && items[idx].op === 'add') {
      idx += 1
    }
    const pairCount = Math.min(addStart - remStart, idx - addStart)
    for (let k = 0; k < pairCount; k += 1) {
      const remItem = items[remStart + k]
      const addItem = items[addStart + k]
      const tokens = diffWords(remItem.text, addItem.text)
      remItem.wordTokens = tokens.filter((t) => t.op !== 'add')
      addItem.wordTokens = tokens.filter((t) => t.op !== 'remove')
    }
  }
  return items
}

/** 提取 unified diff 代码块中的纯净变更后代码（剥离行首 + 与被删除的 - 行及 diff 头部） */
export const extractCleanAddedDiffCode = (diffText: string): string => {
  const lines = diffText.replace(/\r\n/g, '\n').split('\n')
  const output: string[] = []
  for (const line of lines) {
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('@@ ') ||
      line === '\\ No newline at end of file'
    ) {
      continue
    }
    if (line.startsWith('-')) {
      continue
    }
    if (line.startsWith('+')) {
      output.push(line.slice(1))
    } else if (line.startsWith(' ')) {
      output.push(line.slice(1))
    } else {
      output.push(line)
    }
  }
  return output.join('\n')
}
