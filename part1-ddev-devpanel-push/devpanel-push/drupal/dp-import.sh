#!/bin/sh
#ddev-generated
# Entry point for the DevPanel console Command webhook, which runs `sh /var/www/html/.devpanel/dp-import.sh`
# with /bin/sh = dash. The webhook log is public, so nothing may reach stdout or stderr: dp-import.bash
# writes its log to .logs/ and its result to a status file.
exec bash "$(dirname "$0")/dp-import.bash" </dev/null >/dev/null 2>&1
