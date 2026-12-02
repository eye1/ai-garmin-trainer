import json
import sys
import tokenize
from io import StringIO


def comments(text):
    found = []
    try:
        for token in tokenize.generate_tokens(StringIO(text).readline):
            if token.type == tokenize.COMMENT:
                found.append([token.start[0], token.string])
    except (tokenize.TokenError, IndentationError) as error:
        raise SystemExit(f'cannot tokenize: {error}')
    return found


def main():
    files = json.load(sys.stdin)
    json.dump({name: comments(text) for name, text in files.items()}, sys.stdout)


if __name__ == '__main__':
    main()
