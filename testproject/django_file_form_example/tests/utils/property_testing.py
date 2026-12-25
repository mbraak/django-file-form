"""
The number of examples for the property based tests.

Set the PROPERTY_TEST_MULTIPLIER environment variable to run more examples; see
.github/workflows/property_tests.yml. Import this module in each property based test, so
it also applies to tests without their own settings.
"""

import os

from hypothesis import settings

MULTIPLIER = int(os.environ.get("PROPERTY_TEST_MULTIPLIER") or "1")


def get_max_examples(max_examples):
    return max_examples * MULTIPLIER


if MULTIPLIER > 1:
    settings.register_profile(
        "more_examples",
        deadline=None,
        # On CI, Hypothesis uses the same examples each time. Use random ones instead.
        derandomize=False,
        max_examples=get_max_examples(settings().max_examples),
    )
    settings.load_profile("more_examples")
