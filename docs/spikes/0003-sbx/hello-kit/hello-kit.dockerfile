# Mixin content is overlaid on the workload's root filesystem.
# COPY without --chown leaves the file owned by root; mode 0555 keeps it read-only.
FROM scratch
COPY --chmod=555 <<'EOF' /usr/local/bin/spike-hello
#!/bin/sh
echo "hello from the spike kit"
EOF
