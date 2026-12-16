# Stage the kit's files in /rootfs with their final modes: dcg and its config
# and pack, the work-tree snapshot hook, the managed settings that register
# both hooks, and the user settings new-sandbox merges into the agent's own. dcg is the pinned release, and the build fails if its checksum
# doesn't match (ADR-0002).
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS stage
ARG DCG_VERSION=0.18.1
ARG DCG_SHA256=ef067df4607f3abfd2da467a28048b8da6a91790f4ad9b51b9f95c14a70ad53a
ADD https://github.com/Dicklesworthstone/destructive_command_guard/releases/download/v${DCG_VERSION}/dcg-x86_64-unknown-linux-musl.tar.xz /tmp/dcg.tar.xz
COPY managed-settings.json user-settings.json dcg/config.toml dcg/sandbox-guard.yaml snapshot/snapshot-work-tree.sh /tmp/kit/
RUN echo "${DCG_SHA256}  /tmp/dcg.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/dcg.tar.xz -C /tmp dcg \
 && install -D -m 555 /tmp/dcg /rootfs/usr/local/bin/dcg \
 && install -D -m 555 /tmp/kit/snapshot-work-tree.sh /rootfs/usr/local/bin/snapshot-work-tree \
 && install -D -m 444 /tmp/kit/managed-settings.json /rootfs/etc/claude-code/managed-settings.json \
 && install -D -m 444 /tmp/kit/user-settings.json /rootfs/usr/local/share/agent-sandboxes/claude-user-settings.json \
 && install -D -m 444 /tmp/kit/config.toml /rootfs/etc/dcg/config.toml \
 && install -D -m 444 /tmp/kit/sandbox-guard.yaml /rootfs/etc/dcg/packs/sandbox-guard.yaml

# Overlaid on the stock claude workload's root filesystem. COPY keeps the staged
# modes (directories 0755, files read-only), and without --chown everything is
# owned by root.
FROM scratch
COPY --from=stage /rootfs/ /
