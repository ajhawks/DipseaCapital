# syntax=docker/dockerfile:1
#
# whisper.cpp `whisper-server` for the Oracle VM (S4.7). CPU only, non-root.
# Built from the official source at a pinned release tag; the tag's commit is
# checked so a moved tag fails the build instead of building something else.
# The model is NOT in the image: it is mounted read-only at /models (see
# deploy/oracle/docker-compose.yml and fetch-model.sh).
#
# CPU tuning: not GGML_NATIVE (its -mcpu=native detection breaks under Docker
# Desktop on Apple silicon). On arm64 it targets ARMv8.2-A + dot product + fp16,
# which both the Ampere A1 (Neoverse N1) and Apple M-series CPUs have. On x86-64
# (GCE e2 machines, S4.8; CI) it enables AVX/AVX2/FMA/F16C, which every e2 CPU
# (Intel Broadwell or newer, AMD EPYC) has; without them inference is several
# times slower.
ARG DEBIAN_IMAGE=debian:bookworm-slim

FROM ${DEBIAN_IMAGE} AS build
ARG WHISPER_CPP_TAG=v1.9.6
ARG WHISPER_CPP_COMMIT=96ec4d9823e9d0211944172da35f9f29134af990
ARG GGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --depth 1 --branch "${WHISPER_CPP_TAG}" https://github.com/ggml-org/whisper.cpp.git . \
 && test "$(git rev-parse HEAD)" = "${WHISPER_CPP_COMMIT}"
RUN set -eu; \
    arm=""; \
    if [ "$(uname -m)" = "aarch64" ]; then arm="-DGGML_CPU_ARM_ARCH=${GGML_CPU_ARM_ARCH}"; fi; \
    if [ "$(uname -m)" = "x86_64" ]; then arm="-DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON"; fi; \
    cmake -S . -B build \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DGGML_NATIVE=OFF $arm \
      -DGGML_CCACHE=OFF \
      -DWHISPER_BUILD_TESTS=OFF \
      -DWHISPER_SDL2=OFF \
      -DWHISPER_CURL=OFF \
 && cmake --build build --config Release --target whisper-server -j"$(nproc)" \
 && strip build/bin/whisper-server

FROM ${DEBIAN_IMAGE} AS runtime
# libgomp1: OpenMP threads; curl: the container healthcheck only.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgomp1 curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin whisper
COPY --from=build /src/build/bin/whisper-server /usr/local/bin/whisper-server
USER whisper
WORKDIR /tmp
EXPOSE 8178
# No auth of its own: it must only ever be reachable on the internal network.
# Audio is processed in memory; nothing is written (the container is read-only).
ENTRYPOINT ["whisper-server"]
CMD ["--model", "/models/ggml-base.en.bin", "--host", "0.0.0.0", "--port", "8178", "--language", "en", "--threads", "2"]
