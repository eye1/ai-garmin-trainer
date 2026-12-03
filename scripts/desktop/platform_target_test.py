"""The finite target map and host selection; no build."""

import json
import unittest
from unittest.mock import patch

import platform_target


class PlatformTargetTests(unittest.TestCase):
    def test_exactly_two_pinned_targets_with_official_node_archives(self):
        targets = platform_target.targets()
        self.assertEqual(sorted(targets), ['macos-arm64', 'windows-x64'])
        windows = targets['windows-x64']
        self.assertEqual(
            (windows['triple'], windows['bundle'], windows['node']),
            ('x86_64-pc-windows-msvc', 'nsis', 'node.exe'),
        )
        self.assertEqual(
            windows['nodeSha256'],
            '4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3',
        )
        self.assertEqual(
            targets['macos-arm64']['nodeSha256'],
            'e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d',
        )
        inputs = json.loads(platform_target.INPUTS.read_text())
        for target in targets.values():
            self.assertTrue(
                target['nodeArchive'].startswith('node-v' + inputs['nodeVersion'] + '-')
            )

    def test_unsupported_platforms_and_foreign_hosts_refuse(self):
        for bad in ['linux-x64', 'windows-arm64', 'macos-x64', '']:
            with self.assertRaises(ValueError):
                platform_target.target(bad)
        for host in [('linux', 'x86_64'), ('win32', 'arm64'), ('darwin', 'x86_64')]:
            with (
                self.subTest(host=host),
                patch('platform_target.sys.platform', host[0]),
                patch('platform_target.platform.machine', return_value=host[1]),
            ):
                with self.assertRaises(ValueError):
                    platform_target.host()
        with (
            patch('platform_target.sys.platform', 'win32'),
            patch('platform_target.platform.machine', return_value='AMD64'),
        ):
            self.assertEqual(platform_target.host(), 'windows-x64')
            with self.assertRaisesRegex(ValueError, 'native host'):
                platform_target.require_host('macos-arm64')
        with (
            patch('platform_target.sys.platform', 'darwin'),
            patch('platform_target.platform.machine', return_value='arm64'),
        ):
            self.assertEqual(platform_target.require_host('macos-arm64'), 'macos-arm64')
            with self.assertRaisesRegex(ValueError, 'native host'):
                platform_target.require_host('windows-x64')


if __name__ == '__main__':
    unittest.main()
