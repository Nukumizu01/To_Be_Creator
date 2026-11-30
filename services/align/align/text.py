"""文本规则：与 packages/spec `spokenText()` 逐字对齐。

词流只覆盖「被读出来的字」：标点与空白不算词。这里的字符集必须和
`packages/spec/src/invariants.ts` 的 `NON_SPOKEN` 保持一致，否则
`actualText !== spokenText(segment.text)` 会让 spec 校验失败。
"""

from __future__ import annotations

# 与 packages/spec/src/invariants.ts 的 NON_SPOKEN 完全一致（逐字符展开）。
_NON_SPOKEN: frozenset[str] = frozenset(
    (
        "，",
        "。",
        "！",
        "？",
        "；",
        "：",
        "、",
        "…",
        "—",
        "–",
        "－",
        "-",
        "·",
        "．",
        "「",
        "」",
        "『",
        "』",
        "“",
        "”",
        "‘",
        "’",
        "（",
        "）",
        "《",
        "》",
        "【",
        "】",
        "〈",
        "〉",
        "(",
        ")",
        "[",
        "]",
        '"',
        "'",
        ",",
        ".",
        "?",
        "!",
        ";",
        ":",
        "~",
        "`",
        "/",
        "\\",
    )
)

# JS 正则 \s 的集合（Python str.isspace() 少 \ufeff，多 \u200b，显式补齐/排除）。
_JS_WHITESPACE: frozenset[str] = frozenset(
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000\ufeff"
)


def is_spoken(ch: str) -> bool:
    return ch not in _NON_SPOKEN and ch not in _JS_WHITESPACE and not ch.isspace()


def spoken_text(text: str) -> str:
    """去掉标点与空白后的「朗读文本」，与 spec 的 `spokenText` 相同。"""
    return "".join(ch for ch in text if is_spoken(ch))
