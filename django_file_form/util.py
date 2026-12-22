from typing import TypeVar

T = TypeVar("T")


def get_list(v: T | list[T]) -> list[T]:
    if isinstance(v, list):
        return v
    else:
        return [v]
