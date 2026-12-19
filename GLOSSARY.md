# Glossary

## Recap

A structured summary of one video: video metadata, abstract, main takeaway, timestamped highlights, sections, conclusion, and optional generation metadata.

## Timepoint

A timestamped highlight or section point in a recap. A valid timepoint has matching `time` and `seconds` values for the same moment in the video.

## Preview link

A link to the web app's preview route whose URL fragment carries an encoded recap payload. The fragment format is shared; the app URL is caller context.

## Sync group

The browsers that share one library through device sync. A pairing key gives access to the group's encrypted online copy, and an encryption key, known only to the devices, decrypts it.

## Pairing link

A private link to the saved page whose URL fragment carries a sync group's two keys. Whoever holds it can read and change the synced library and manage its short links.
