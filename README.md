# Kith & Kin

Birthdays, anniversaries, gifts and wish lists for family and friends.
One small container: Python standard library and SQLite, nothing else to install.

## Start

    unzip kith-and-kin.zip && cd kith-and-kin
    docker compose up -d --build

Open `http://<server-ip>:27418` and enter `4321`.

## Update

Replace this folder's contents with the new version, keep your `.env`, and run
`docker compose up -d --build`. Your data stays in its volume.

## iPhone

In Safari, tap Share, then Add to Home Screen. It opens full screen and asks
for the code once. Dark is the default; People, Appearance changes it per device.

## Change the code or port

    cp .env.example .env      # edit ACCESS_CODE and PORT
    docker compose up -d

Changing the code signs out every device. Five wrong codes from one address
start a wait of 30 seconds that doubles up to 15 minutes. Behind a reverse
proxy every visitor shares one address, so they share that wait too.

If this will be reachable from the internet, set a long code (letters work).

## Portainer

Push this folder to a Git repo and create the stack from that repo, since the
image is built from the Dockerfile. Set ACCESS_CODE and PORT as stack variables.

## About fields

On a person's page, "Add field" lets you name a field (Kids, Shoe size) and fill
it in. Names you've used show up as quick-add buttons for everyone else.

## Wish list links

On a person's page, "Create link" makes a private link where they can add to
and remove from their own list without the code. It shows only their list. The
link uses whatever address you have open at the time, so open the site at an
address they can reach before copying it. "Turn off link" stops it working.

## Backup and restore

People page, "Download a backup" gives you the whole database as one file.
To restore it:

    docker compose stop
    docker compose run --rm --no-deps --user root --cap-add CHOWN --cap-add DAC_OVERRIDE \
      -v "$PWD/kith-backup.db:/restore.db:ro" kith-and-kin \
      sh -c 'rm -f /data/kith.db-wal /data/kith.db-shm; cp /restore.db /data/kith.db; chown kith:kith /data/kith.db'
    docker compose up -d

Data lives in the `kith-data` Docker volume. `docker compose down` keeps it;
`docker compose down -v` deletes it.

## Fonts

Bitter and Fira Sans, both under the SIL Open Font License 1.1.
