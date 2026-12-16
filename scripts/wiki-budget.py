"""Optional offline counter. Input is a --prefixes benchmark JSON, never a chat log."""
import json
import sys
from pathlib import Path

import tiktoken


def load(file):
    return json.loads(Path(file).read_text(encoding="utf-8-sig"))


def prior_prefix(row, pages):
    # The pre-change run recorded candidates, paths and length but not the rendered prefix.
    if not row["ranked"]:
        return ""
    parts = []
    for index in row["ranked"]:
        page = pages[index]
        location = f"可直接 Read /wiki/{page['pageId']}.md"
        paths = [path for path in row["paths"] if path in page["sources"]]
        source = f"，源码 {paths[0]}" if paths else ""
        parts.append(f"「{page['title']}」({location}{source})")
    return "（Antumi 系统提示，不是用户发言，不必提起：当前问题关联项目 Wiki：" + "、".join(parts) + "。仅供参考。）\n\n"


def main():
    encoder = tiktoken.get_encoding("o200k_base")
    if sys.argv[1] == "--count":
        texts = json.load(sys.stdin)
        print(json.dumps([len(encoder.encode_ordinary(text)) for text in texts]))
        return
    pages = load(Path(__file__).with_name("wiki-pages.json"))
    current = load(sys.argv[1])
    prior = load(sys.argv[2])
    rows = []
    for before, after in zip(prior["rows"], current["rows"], strict=True):
        old = prior_prefix(before, pages)
        if before["id"] != after["id"] or len(old) != before["chars"] or len(after["prefix"]) != after["chars"]:
            raise ValueError(f"fixture mismatch at {before['id']}")
        rows.append([before["id"], len(encoder.encode(old)), len(encoder.encode(after["prefix"]))])
    print(json.dumps({
        "encoding": encoder.name,
        "columns": ["id", "reconstructedBefore", "after"],
        "rows": rows,
        "original": [sum(row[i] for row in rows[:30]) for i in (1, 2)],
        "extra": [sum(row[i] for row in rows[30:]) for i in (1, 2)],
        "currentInputs": {key: len(encoder.encode(text)) for key, text in current["inputs"].items()},
    }, indent=2))


if __name__ == "__main__":
    main()
