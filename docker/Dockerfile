# Pinned Pi. Do not float to @latest.
FROM node:22.21-bookworm-slim

ARG PI_VERSION=1.9.1
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${PI_VERSION} \
  && pi --version

COPY plugin /opt/pigate
ENV PIGATE_ROOT=/opt/pigate
ENV PIGATE_TRACE_DIR=/traces
WORKDIR /work
