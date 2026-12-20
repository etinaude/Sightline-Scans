import os
import sys

# The modules under test are scripts in the folder above, not an installed package.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def pytest_configure(config):
    # CI leaves these out (-m "not slow"): the merges and wall meshes take ~10 s each.
    config.addinivalue_line('markers', 'slow: merges and wall meshes, ~10 s each; CI skips them')
