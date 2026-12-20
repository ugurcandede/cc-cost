# A throwaway sshd for test/store-ssh (see run.sh). Alpine without its tar package, so the server's tar is
# BusyBox's: the strictest of the three the SSH store supports.
FROM alpine:3.25
# "*", not adduser's "!": sshd refuses a locked account even to a key
RUN apk add --no-cache openssh-server \
    && ssh-keygen -A \
    && adduser -D -s /bin/sh cc \
    && echo 'cc:*' | chpasswd -e \
    && install -d -m 700 -o cc -g cc /home/cc/.ssh
EXPOSE 22
# The public key comes at start, in KEY, so the image holds none
CMD ["sh", "-c", "printf '%s\\n' \"$KEY\" > /home/cc/.ssh/authorized_keys && chown cc:cc /home/cc/.ssh/authorized_keys && exec /usr/sbin/sshd -D -e"]
