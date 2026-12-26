"""Run the Node tests in tests/*_test.js against the real extension sources.

GNOME Shell and its libraries are replaced by the mocks in tests/shell_mocks.js
and in the tests themselves; tests/preferences_test.js uses the real GTK where a
display is available. No test establishes behaviour in a running GNOME Shell.
"""
from pathlib import Path
import os
import resource
import signal
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
TIMEOUT_SECONDS = 120
# Per process. Node's own heap limit does not cover all of its memory.
MEMORY_BYTES = 1024 ** 3


def limit_memory():
    resource.setrlimit(resource.RLIMIT_DATA, (MEMORY_BYTES, MEMORY_BYTES))


class NodeTests(unittest.TestCase):
    def test_node_suites(self):
        suites = sorted(str(p.relative_to(ROOT)) for p in (ROOT / 'tests').glob('*_test.js'))
        self.assertTrue(suites, 'no Node test suites found')
        # Node runs every suite in its own process. They share a process group,
        # so that none of them keeps running after a timeout.
        process = subprocess.Popen(
            ['node', '--test', '--test-concurrency=4', *suites],
            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            start_new_session=True, preexec_fn=limit_memory,
        )
        try:
            output, _ = process.communicate(timeout=TIMEOUT_SECONDS)
        finally:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
        self.assertEqual(process.returncode, 0, output)


if __name__ == '__main__':
    unittest.main()
