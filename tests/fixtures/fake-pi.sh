#!/bin/sh
# Stands in for `pi --mode json`. Prints what the real one prints: one JSON event a line.
echo '{"type":"turn_start"}'
echo '{"type":"message_end","message":{"role":"user","content":"spec"}}'
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"working"}],"usage":{"input":1000,"output":50,"cacheRead":0,"cacheWrite":0},"stopReason":"toolUse"}}'
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"fixed it"}],"usage":{"input":1200,"output":80,"cacheRead":900,"cacheWrite":0},"stopReason":"stop"}}'
