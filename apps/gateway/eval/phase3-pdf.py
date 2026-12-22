"""Independently verify private replay quotes on 1-based physical PDF pages.

python -I -B -X utf8 apps/gateway/eval/phase3-pdf.py ../public ../phase3-pdf
Requires pypdf. No OCR, punctuation folding, fuzzy search or cross-page matches.
"""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

import pypdf


def compact(text):
    return " ".join(text.split())


def unfold(text):
    return text.translate(str.maketrans({"ﬁ": "fi", "ﬂ": "fl", "ﬀ": "ff", "ﬃ": "ffi", "ﬄ": "ffl"}))


def match(source, corpus):
    file, page, quote = source["file"], source["page"], compact(source["quote"])
    if file not in corpus:
        return "unknown_file"
    if source["type"] != "page" or not isinstance(page, str) or not re.fullmatch(r"[1-9][0-9]{0,5}", page):
        return "invalid_page"
    index = int(page) - 1
    if index >= len(corpus[file]):
        return "invalid_page"
    if not quote:
        return "empty_quote"
    variants = corpus[file][index]
    if any(quote in text for text in variants):
        return "whitespace"
    if any(unfold(quote) in unfold(text) for text in variants):
        return "ligature"
    return "missing"


def audit(directory, output):
    replay = json.loads((output / "private-replay.json").read_text(encoding="utf8"))
    docs = {}
    for name, expected in replay["fixtures"].items():
        path = directory / name
        if name != path.name or path.suffix.lower() != ".pdf" or sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError("Unrecognized or changed document")
        reader = pypdf.PdfReader(path)
        docs[name] = [(compact(p.extract_text(extraction_mode="layout", layout_mode_space_vertically=False)),
                       compact(p.extract_text())) for p in reader.pages]
    groups = {"historical": Counter(), "retained": Counter(), "context": Counter()}
    failures, pages, distinct = [], set(), set()
    for row in replay["rows"]:
        for part in ("historical", "context"):
            for i, source in enumerate(row[part]):
                state = match(source, docs)
                groups[part][state] += 1
                if part == "historical" and row["code"] is None:
                    groups["retained"][state] += 1
                if state not in ("whitespace", "ligature"):
                    failures.append([row["key"], row["index"], part, i, state])
                elif part == "historical":
                    pages.add((source["file"], source["page"]))
                    distinct.add((source["file"], source["page"], source["quote"]))
    stats = replay["audit"]
    if (groups["historical"].total() != stats["citations"] or
            groups["retained"].total() != stats["acceptedOriginalCitations"] or
            groups["context"].total() != stats["extraContext"]):
        raise ValueError("Counts do not match replay")
    result = dict(stats, parser="pypdf " + pypdf.__version__, documents=len(docs),
                  physicalPages=sum(map(len, docs.values())), citedDocuments=len({k for k, _ in pages}),
                  citedPages=len(pages), distinctQuotes=len(distinct), match=groups, failures=failures)
    report = json.dumps(result, ensure_ascii=False, indent=2)
    (output / "audit.json").write_text(report, encoding="utf8")
    print(report)
    return int(bool(failures))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Expected corpus and private replay directory")
    raise SystemExit(audit(Path(sys.argv[1]), Path(sys.argv[2])))
