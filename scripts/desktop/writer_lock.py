"""Observe the desktop database writer lock without taking ownership.

The backend holds an exclusive SQLite lock on `<database>.trainer-lock` for its
lifetime; the operating system releases it when that process ends. The file
itself may remain and is never evidence of ownership.
"""

import sqlite3
from pathlib import Path

SUFFIX = '.trainer-lock'


def path(database):
    return Path(str(database) + SUFFIX)


def held(database):
    lock = path(database)
    if not lock.exists():
        return False
    try:
        connection = sqlite3.connect(
            lock.as_uri() + '?mode=rw', uri=True, timeout=0, isolation_level=None
        )
    except sqlite3.OperationalError:
        return False
    try:
        connection.execute('pragma journal_mode=off')
        connection.execute('pragma locking_mode=exclusive')
        connection.execute('begin exclusive')
        connection.execute('rollback')
        return False
    except sqlite3.OperationalError:
        return True
    finally:
        connection.close()
