#!/usr/bin/env bash
# Fixture: the "if" is never closed, so bash -n must fail (P1, I9).
if true; then
  echo "never closed"
