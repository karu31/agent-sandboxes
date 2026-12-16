# Stage the kit's files in /rootfs with their final modes: the pinned mise
# binary (the build fails if its checksum doesn't match), its system config
# and corepack postinstall hook, the login-shell PATH snippet and the
# Playwright package list the install hook reads.
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS stage
ARG MISE_VERSION=2026.12.6
ARG MISE_SHA256=439de81e1c603643c144cb74b81bf5655b5211086e9480470c236d341bf0f070
ADD https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-x64-musl /tmp/mise
COPY mise.toml corepack-enable.sh mise-path.sh playwright-deps.txt /tmp/kit/
RUN echo "${MISE_SHA256}  /tmp/mise" | sha256sum -c - \
 && install -D -m 555 /tmp/mise /rootfs/usr/local/bin/mise \
 && install -D -m 444 /tmp/kit/mise.toml /rootfs/etc/mise/config.toml \
 && install -D -m 555 /tmp/kit/corepack-enable.sh /rootfs/usr/local/libexec/agent-sandboxes/corepack-enable \
 && install -D -m 444 /tmp/kit/mise-path.sh /rootfs/etc/profile.d/mise-path.sh \
 && install -D -m 444 /tmp/kit/playwright-deps.txt /rootfs/usr/local/share/agent-sandboxes/playwright-deps.txt

# Overlaid on the workload's root filesystem, owned by root.
FROM scratch
COPY --from=stage /rootfs/ /
# The shims run the Node, npm, corepack, pnpm and yarn versions the repo picks.
# sbx appends a mixin's PATH elements to the workload's PATH.
ENV PATH=/home/agent/.local/share/mise/shims
# corepack fetches the repo's package manager without asking first.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
