# Orchestrator trips

## By arm

| arm | runs | calls | explore | preTrips | lateTrips | author | dispatch | horde | ops |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | 9 | 11.11 | 3.11 | 2.56 | 0.56 | 1.00 | 2.00 | 0.00 | 2.89 |
| X2 | 9 | 11.11 | 3.33 | 2.33 | 1.00 | 0.89 | 2.00 | 0.11 | 2.11 |
| X1 | 9 | 7.44 | 0.00 | 0.00 | 0.00 | 0.33 | 3.00 | 1.22 | 0.89 |
| X6 | 9 | 8.89 | 3.78 | 2.89 | 0.89 | 1.00 | 1.22 | 0.22 | 0.56 |

## Runs

| id | arm | task | green | calls | explore | preTrips | lateTrips | firstAuthor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e1b-A-r1-mvij55lz | A | e1b | true | 10 | 3 | 2 | 1 | 4 |
| kick-X2-r1-mvij7xbe | X2 | kick | true | 11 | 3 | 2 | 1 | 5 |
| kick-X1-r1-mvij7x22 | X1 | kick | true | 7 | 0 | 0 | 0 | - |
| kick-A-r1-mvij7wt2 | A | kick | true | 12 | 3 | 2 | 1 | 4 |
| gate-X2-r1-mvijsx94 | X2 | gate | true | 12 | 5 | 4 | 1 | 7 |
| gate-X1-r1-mvijswyx | X1 | gate | true | 7 | 0 | 0 | 0 | - |
| gate-A-r1-mvijswqa | A | gate | true | 13 | 4 | 4 | 0 | 6 |
| e1b-X1-r1-mvijva6c | X1 | e1b | true | 7 | 0 | 0 | 0 | - |
| e1b-X2-r1-mvijvr6l | X2 | e1b | true | 9 | 3 | 2 | 1 | 4 |
| kick-A-r2-mvijw3iu | A | kick | true | 11 | 3 | 2 | 1 | 4 |
| kick-X2-r2-mvijxa69 | X2 | kick | false | 10 | 3 | 3 | 0 | - |
| kick-X1-r2-mvijx1zp | X1 | kick | false | 8 | 0 | 0 | 0 | 3 |
| gate-A-r2-mvijz6k5 | A | gate | true | 12 | 5 | 4 | 1 | 6 |
| gate-X2-r2-mvik0aok | X2 | gate | true | 14 | 1 | 0 | 1 | 7 |
| e1b-A-r2-mvik111k | A | e1b | true | 9 | 2 | 2 | 0 | 4 |
| gate-X1-r2-mvik075l | X1 | gate | true | 8 | 0 | 0 | 0 | 3 |
| e1b-X2-r2-mvik2r3j | X2 | e1b | true | 10 | 4 | 2 | 2 | 4 |
| e1b-X1-r2-mvik240n | X1 | e1b | true | 7 | 0 | 0 | 0 | - |
| kick-A-r3-mvik2w7m | A | kick | true | 12 | 3 | 2 | 1 | 4 |
| kick-X2-r3-mvik4991 | X2 | kick | false | 11 | 3 | 2 | 1 | 5 |
| kick-X1-r3-mvik44rx | X1 | kick | true | 8 | 0 | 0 | 0 | - |
| gate-A-r3-mvik5z88 | A | gate | true | 12 | 3 | 3 | 0 | 5 |
| gate-X2-r3-mvik7rpz | X2 | gate | true | 12 | 5 | 4 | 1 | 7 |
| e1b-A-r3-mvik8fbc | A | e1b | true | 9 | 2 | 2 | 0 | 4 |
| gate-X1-r3-mvik6u0e | X1 | gate | true | 7 | 0 | 0 | 0 | - |
| e1b-X1-r3-mvik9jvw | X1 | e1b | true | 8 | 0 | 0 | 0 | 3 |
| e1b-X2-r3-mvika1sf | X2 | e1b | true | 11 | 3 | 2 | 1 | 5 |
| e1b-X6-r1-mvip8iqb | X6 | e1b | true | 8 | 3 | 2 | 1 | 4 |
| gate-X6-r1-mvipac3j | X6 | gate | true | 11 | 5 | 4 | 1 | 5 |
| kick-X6-r1-mvipabux | X6 | kick | true | 8 | 3 | 2 | 1 | 4 |
| kick-X6-r2-mvipacco | X6 | kick | true | 9 | 3 | 2 | 1 | 5 |
| e1b-X6-r2-mvipcyhm | X6 | e1b | true | 8 | 3 | 2 | 1 | 4 |
| gate-X6-r3-mvjim6u0 | X6 | gate | true | 10 | 6 | 4 | 2 | 5 |
| gate-X6-r2-mvjim67y | X6 | gate | true | 10 | 4 | 4 | 0 | 5 |
| kick-X6-r3-mvjim6i8 | X6 | kick | true | 9 | 5 | 4 | 1 | 5 |
| e1b-X6-r3-mvjiogwi | X6 | e1b | true | 7 | 2 | 2 | 0 | 3 |
