from typing import Any, TypeVar

from django.db import models

_M = TypeVar("_M", bound=models.Model)


class ModelManager(models.Manager[_M]):
    def try_get(self, **kwargs: Any) -> _M | None:
        qs = self.get_queryset().filter(**kwargs)
        if qs.exists():
            return qs.get()
        else:
            return None
