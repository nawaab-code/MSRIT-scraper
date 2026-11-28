"""Authenticated academic GETs only. Login remains in Playwright; no credentials on disk."""
import json
import logging
import re
import sys
from urllib.parse import urljoin, urlsplit

from scrapling import Selector

logging.disable(logging.CRITICAL)  # Fetcher logs can contain private portal URLs.


def text(node):
    # Match normal HTML whitespace collapsing used by browser innerText.
    return re.sub(r"[ \t\r\n\f]+", " ", str(node.get_all_text(separator="", strip=False))).strip()


def table_rows(table):
    # Layout tables may wrap academic tables. Only visit rows owned by this
    # table, not every descendant row again for each wrapping table.
    return table.xpath("./tr | ./thead/tr | ./tbody/tr | ./tfoot/tr")


def parse_academic(html, kind):
    doc = Selector(content=html)
    if doc.css("#dd, #id-type-select, input.digit-input"):
        return {"recognized": False}
    if kind == "attendance":
        records = []
        empty_table = False
        invalid_rows = False
        for table in doc.css("table"):
            rows = table_rows(table)
            headings = [text(h).upper() for row in rows for h in row.xpath("./th")]
            if not any(re.search(r"\bDATE\b", h) for h in headings) or not any(re.search(r"\bSTATUS\b", h) for h in headings):
                continue
            body_rows = [[text(c) for c in row.xpath("./td")] for row in rows]
            body_rows = [cells for cells in body_rows if any(cells)]
            empty_table |= not body_rows
            invalid_rows |= any(len(cells) < 4 or not re.fullmatch(r"\d{2}-\d{2}-\d{4}", cells[1])
                                or not re.fullmatch(r"present|absent", cells[3], re.I) for cells in body_rows)
        for row in doc.css("table tr"):
            cells = [text(c) for c in row.xpath("./td")]
            if len(cells) >= 4 and re.fullmatch(r"\d{2}-\d{2}-\d{4}", cells[1]):
                invalid_rows |= not bool(re.fullmatch(r"present|absent", cells[3], re.I))
                records.append(dict(date=cells[1], timeSlot=cells[2], status=cells[3]))
        body = str(doc.get_all_text(separator="\n", strip=True))

        def grab(pattern):
            match = re.search(pattern, body, re.I)
            return int(match[1]) if match else None

        data = dict(records=records, totalPresent=grab(r"PRESENT\s*\[(\d+)\]"),
                    totalAbsent=grab(r"ABSENT\s*\[(\d+)\]"), stillToGo=grab(r"STILL\s*TO\s*GO\s*\[(\d+)\]"))
        has_records = bool(records) and not invalid_rows
        has_summary = data["totalPresent"] is not None and data["totalAbsent"] is not None
        # Nonzero totals prove history exists, not that an unread page is empty.
        missing_history = not records and ((data["totalPresent"] or 0) > 0 or (data["totalAbsent"] or 0) > 0)
        return dict(recognized=bool(not invalid_rows and not missing_history and (has_records or has_summary or empty_table)), data=data)
    if kind != "cie":
        return {"recognized": False}
    data = []
    recognized = False

    def has_assessment(headers):
        # Eligibility and final totals are excluded when persisting individual
        # marks, so those headings alone cannot prove an empty CIE section.
        return any(h != "FINAL CIE" and re.search(r"\b(?:CIE(?:\s*\d+)?|IA\s*\d+|ASSIGNMENT(?:\s*\d+)?|T\s*\d+|A\s*/\s*Q\s*\d+)\b", h) for h in headers)

    for table in doc.css("table"):
        headers = []
        for row in table_rows(table):
            headings = [text(h).upper() for h in row.xpath("./th")]
            if headings:
                headers = headings  # Portal CSS renders these headers uppercase.
                recognized |= has_assessment(headers)
                continue
            cells = [text(c) for c in row.xpath("./td")]
            if has_assessment(headers) and any(cells):
                data.append({h: cells[i] if i < len(cells) else "" for i, h in enumerate(headers)})
    return dict(recognized=recognized, data=data)


def main():
    # --parse is an offline fixture runner; it performs no HTTP requests.
    if "--parse" in sys.argv:
        for line in sys.stdin:
            item = json.loads(line)
            print(json.dumps(parse_academic(item["html"], item["kind"])), flush=True)
        return
    from scrapling.fetchers import FetcherSession
    with FetcherSession(impersonate=None, stealthy_headers=False, retries=0) as session:
        print(json.dumps({"ready": True}), flush=True)
        for line in sys.stdin:
            try:
                item = json.loads(line)
                # Browser supplies cookies from this exact URL after normal login.
                url = item["url"]
                origin = urlsplit(url)[:2]
                # The portal uses a same-origin 303 before rendering details.
                # Follow it explicitly so cookies never travel to another host.
                for _ in range(4):
                    response = session.get(url, cookies=item["cookies"],
                                           headers={"Referer": item["referer"], "User-Agent": item["ua"]},
                                           timeout=15, follow_redirects=False)
                    if response.status not in (301, 302, 303, 307, 308):
                        break
                    location = response.headers.get("location") or response.headers.get("Location")
                    if not location:
                        break
                    next_url = urljoin(url, location)
                    if urlsplit(next_url)[:2] != origin:
                        break
                    url = next_url
                result = {"status": response.status, "recognized": False, "requests": _ + 1}
                if response.status == 200:
                    result.update(parse_academic(response.body, item["kind"]))
                print(json.dumps(result), flush=True)
            except Exception:
                # Exception messages can include cookie values / identity query parameters.
                print(json.dumps({"recognized": False, "error": "fetch_failed"}), flush=True)


if __name__ == "__main__":
    main()
