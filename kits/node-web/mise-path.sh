# node-web kit: Debian's /etc/profile resets PATH for login shells (SSH), so
# add the mise shims back. Other processes get them from the kit's image ENV.
case ":$PATH:" in
  *":$HOME/.local/share/mise/shims:"*) ;;
  *) PATH="$PATH:$HOME/.local/share/mise/shims" ;;
esac
export PATH
