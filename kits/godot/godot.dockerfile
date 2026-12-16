# Stage the package list the install hook reads, with its final mode.
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS stage
COPY godot-deps.txt /tmp/kit/
RUN install -D -m 444 /tmp/kit/godot-deps.txt /rootfs/usr/local/share/agent-sandboxes/godot-deps.txt

# Overlaid on the workload's root filesystem, owned by root.
FROM scratch
COPY --from=stage /rootfs/ /
