import json
import sys
import tokenize
from io import StringIO


def comments(text):
    found = []
    starts = [0]
    for line in text.split('\n'):
        starts.append(starts[-1] + len(line) + 1)
    try:
        for token in tokenize.generate_tokens(StringIO(text).readline):
            if token.type == tokenize.COMMENT:
                start = starts[token.start[0] - 1] + token.start[1]
                found.append([token.start[0], token.string, start, start + len(token.string)])
    except (tokenize.TokenError, IndentationError) as error:
        raise SystemExit(f'cannot tokenize: {error}') from None
    return found


def main():
    files = json.load(sys.stdin)
    json.dump({name: comments(text) for name, text in files.items()}, sys.stdout)


if __name__ == '__main__':
    main()
