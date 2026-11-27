#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""兼容旧回填入口，复用锁、持久日志及回读规则；默认只预览。"""
import sys
from sync_minutes import main

if __name__ == "__main__":
    sys.exit(main(["--backfill-only"] + sys.argv[1:]))
