# PotamPad UI language

Use these terms in labels, tooltips, accessible names and messages. Use
sentence case for actions and ordinary prose. Keep API field names unchanged.

| Term        | Meaning                                                                                   | Example                |
| ----------- | ----------------------------------------------------------------------------------------- | ---------------------- |
| Reviewer    | A person with access to review a room. Available actions depend on permissions.           | Reviewer access        |
| Participant | A person joining a room to work on the task. Use this role across interviews and classes. | Allow new participants |
| Room        | A shared workspace for one document. An alias identifies a room in its link.              | Join room              |
| Room Group  | A collection of rooms managed together.                                                   | Room Groups            |
| Task        | The work assigned in a room. The task title and room alias are distinct.                  | Task information       |

Use **Room duration** for the timer that starts when the first participant
joins. Its tooltip reads “Elapsed time since the first participant joined”.
Reserve “interview” and “candidate” for content specific to interviews.

## Sharing

- **Copy link** copies the participant link. Confirm with “Participant link copied.”
- **Copy reviewer link** copies the reviewer link. Confirm with “Reviewer link copied.”
- In a labeled field, a compact **Copy** button can use the full action as
  its accessible name. Keep the labels **Participant link**, **Reviewer link**
  and **Reviewer secret** distinct.
- For a room with management access, use “Keep your reviewer link private.
  It gives access to room history and management.” If a secret is shown,
  remind the reviewer to save the link or secret. Describe only the rights
  granted by the link.

## Copy by state

| Situation                                       | Text                                              |
| ----------------------------------------------- | ------------------------------------------------- |
| The suggested alias can be edited               | We picked a room name for you. You can change it. |
| An empty title can be edited here               | Add task title                                    |
| An empty title is displayed as plain text       | Untitled task                                     |
| History is empty in a live room with no filters | Edits will appear here as people type.            |
| The complete group list is empty                | No groups yet.                                    |
| A search has no matches in the loaded subset    | No matching groups in the loaded list.            |

Keep loading, failure and empty states distinct. When a filter hides existing
events, describe the filter result. Avoid promising future edits in closed rooms.
