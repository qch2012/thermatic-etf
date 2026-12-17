import re


def _value(char):
    return int(char, 36)  # digits 0-9, letters A-Z = 10-35


def identifiers(code):
    """Classify an issuer's security code: {"cusip": code} for a 9-character CUSIP/CINS, {"sedol": code} for a 7-character SEDOL,
    else {}. Both have a check digit, so placeholders such as `CASHEUR`, `X9USDGSFT` or `BREADUMMY` are rejected, not passed on
    as identifiers (matching treats any identifier we emit as real)."""
    code = (code or "").strip().upper()
    if not code.isalnum():
        return {}
    if len(code) == 9:
        total = 0
        for i, char in enumerate(code[:8]):
            v = _value(char) * (2 if i % 2 else 1)
            total += v // 10 + v % 10
        return {"cusip": code} if code[8].isdigit() and (10 - total % 10) % 10 == int(code[8]) else {}
    if len(code) == 7:
        total = sum(_value(char) * w for char, w in zip(code[:6], (1, 3, 1, 7, 3, 9)))
        return {"sedol": code} if code[6].isdigit() and (10 - total % 10) % 10 == int(code[6]) else {}
    return {}


def spreadsheet_code(code, lengths=(7, 9)):
    """Undo what a spreadsheet does to a security code before the issuer exports it: (identifiers, is_security).
    Lost leading zeros are put back if the check digit then fits (`97023105` -> Boeing's 097023105). A CUSIP like 75513E101 read as a number
    (`7.55E+105`, `INF`) can't be recovered, but it still shows the row is a security and not cash."""
    code = (code or "").strip().upper()
    ids = identifiers(code)
    if not ids and code.isdigit():
        ids = next(filter(None, (identifiers(code.zfill(n)) for n in lengths)), {})
    return ids, bool(ids) or bool(re.fullmatch(r"\d(\.\d+)?E\+\d+|INF", code))


def pct(value):
    """A published percent (`8.5`, `"8.5%"`, `"1,234.5"`, `None`) as a fraction: 8.5 -> 0.085."""
    if isinstance(value, str):
        value = value.strip().rstrip("%").replace(",", "")
    return round(float(value or 0) / 100, 10)
