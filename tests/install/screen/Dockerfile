# A small Debian with systemd, for drive.py:  docker build -t homelab-systemd-test tests/install/screen
FROM debian:13
ENV container=docker
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q systemd systemd-sysv dbus curl ca-certificates openssh-server cron \
  && apt-get clean && rm -f /lib/systemd/system/multi-user.target.wants/getty* /etc/systemd/system/getty.target.wants/*
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
