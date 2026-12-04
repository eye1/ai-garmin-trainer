"""Ordered parallel per-file work for identity hashing.

Results come back in input order, so digests built from them are identical to
a serial walk. The first failure in input order is raised; nothing partial is
returned. Threads suit this work: file reads and hashlib release the GIL, and on
Windows each open pays a separate antivirus scan that overlaps across threads.
"""

from concurrent.futures import ThreadPoolExecutor
import os

WORKERS = min(32, (os.cpu_count() or 1) * 4)


def map_ordered(function, items):
    """`[function(item) for item in items]`, computed concurrently."""
    items = list(items)
    if len(items) < 2:
        return [function(item) for item in items]
    with ThreadPoolExecutor(max_workers=WORKERS) as executor:
        return list(executor.map(function, items))
