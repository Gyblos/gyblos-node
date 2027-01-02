#!/usr/bin/env python3
"""Asks the same question 20 times, one at a time, and measures each answer.

Python 3.8 or later, no packages to install. It sends one fixed prompt to the
address you give, prints the figures and writes them to a CSV file. It sends
nothing anywhere else. Ctrl+C stops it and keeps what it has measured.

Straight to vLLM, on the server:
  python3 measure.py --url http://127.0.0.1:8000/v1 --model Qwen3.6-35B-A3B --out vllm.csv

If the address needs an API key, put it in MEASURE_API_KEY.
"""
import argparse, csv, http.client, json, os, statistics, sys, time
from urllib.parse import urlsplit

PROMPT = (
    "Explain how ocean tides work to a curious adult. Cover the Moon, the Sun, "
    "spring and neap tides, and why some coasts have much larger tides than "
    "others. Write at least 600 words in plain paragraphs."
)
FIELDS = ["n", "ok", "first_token_ms", "total_ms", "input_tokens", "output_tokens", "tokens_per_second", "finish", "error"]


def ask(url, model, max_tokens, key, thinking_switch):
    body = {
        "model": model,
        "messages": [{"role": "user", "content": PROMPT}],
        "max_tokens": max_tokens,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if thinking_switch:
        body["chat_template_kwargs"] = {"enable_thinking": False}
    headers = {"content-type": "application/json"}
    if key:
        headers["authorization"] = "Bearer " + key
    kind = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    connection = kind(url.hostname, url.port, timeout=300)
    first = last = usage = finish = None
    start = time.perf_counter()
    try:
        connection.request("POST", url.path.rstrip("/") + "/chat/completions", json.dumps(body), headers)
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError("status %d: %s" % (response.status, response.read(300).decode("utf-8", "replace")))
        for raw in response:
            line = raw.decode("utf-8").strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            event = json.loads(data)
            if event.get("error"):
                raise RuntimeError(json.dumps(event["error"])[:300])
            usage = event.get("usage") or usage
            for choice in event.get("choices") or []:
                finish = choice.get("finish_reason") or finish
                if (choice.get("delta") or {}).get("content"):
                    last = time.perf_counter()
                    first = first or last
        end = time.perf_counter()
    finally:
        connection.close()
    if first is None:
        raise RuntimeError("the answer had no text")
    if finish is None:
        raise RuntimeError("the answer was cut before its end")
    if not usage or not usage.get("completion_tokens"):
        raise RuntimeError("the answer came without token counts")
    output = usage["completion_tokens"]
    return {
        "first_token_ms": round((first - start) * 1000, 1),
        "total_ms": round((end - start) * 1000, 1),
        "input_tokens": usage.get("prompt_tokens"),
        "output_tokens": output,
        "tokens_per_second": round((output - 1) / (last - first), 2) if output > 1 and last > first else None,
        "finish": finish,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--count", type=int, default=20)
    parser.add_argument("--max-tokens", type=int, default=512)
    parser.add_argument("--no-thinking-switch", action="store_true", help="for the Gyblos half: the seller already turns thinking off")
    options = parser.parse_args()
    url = urlsplit(options.url)
    if url.scheme not in ("http", "https") or not url.hostname:
        parser.error("--url must look like http://127.0.0.1:8000/v1")
    rows = []
    with open(options.out, "x", newline="") as file:
        table = csv.DictWriter(file, FIELDS)
        table.writeheader()
        try:
            for n in range(1, options.count + 1):
                try:
                    row = {"n": n, "ok": True, **ask(url, options.model, options.max_tokens, os.environ.get("MEASURE_API_KEY", "").strip(), not options.no_thinking_switch)}
                except (OSError, ValueError, RuntimeError, http.client.HTTPException) as error:
                    row = {"n": n, "ok": False, "error": str(error) or type(error).__name__}
                rows.append(row)
                table.writerow(row)
                file.flush()
                print(" ".join("%s=%s" % (name, row[name]) for name in FIELDS if row.get(name) is not None), flush=True)
        except KeyboardInterrupt:
            print("Stopped.")
    good = [row for row in rows if row["ok"]]
    print("\n%d of %d answers finished." % (len(good), len(rows)))
    later = [row for row in good if row["n"] > 1]
    if good and good[0]["n"] == 1:
        print("First answer, apart: first token %s ms, %s tokens per second" % (good[0]["first_token_ms"], good[0]["tokens_per_second"]))
    for name in ("first_token_ms", "total_ms", "tokens_per_second", "output_tokens"):
        values = [row[name] for row in later if row[name] is not None]
        if values:
            print("%-18s median %s  lowest %s  highest %s" % (name, round(statistics.median(values), 2), min(values), max(values)))
    return 0 if rows and len(good) == len(rows) else 1


if __name__ == "__main__":
    sys.exit(main())
