# Frontend Contract & Discovery (`NotesAI` / NoteDesk Expo App)

## 1. Existing Expo Project Overview
- **Framework**: Expo SDK 58 (`~58.1.0`), React `19.3.0`, React Native `0.88.1`, JavaScript (blank template, `index.js` -> `App.js`).
- **Navigation Library**: `@react-navigation/native` (`^7.5.2`), `@react-navigation/native-stack` (`^7.21.1`), `@react-navigation/bottom-tabs` (`^7.22.0`).
- **State Management**: React Context (`src/context/NotesContext.js` providing `NotesProvider` and `useNotes()`).
- **Design Tokens & Fonts**: `src/theme/tokens.js` with Google Fonts (`@expo-google-fonts/public-sans`, `kalam`, `patrick-hand`, `caveat`) and `@expo/vector-icons` (`MaterialIcons`).
- **Environment & Existing Network Calls**: No `.env` or API/Supabase calls exist yet in the frontend. All data is currently mocked in `src/data/mockNotes.js` and held in React state inside `NotesContext`.

## 2. Screens & Navigation Structure

### Implemented Navigator Tree (`src/navigation/RootNavigator.js`)
- `MainTabs` (Bottom Tab Navigator)
  - `Home` (`src/screens/HomeScreen.js`)
  - `Library` (`src/screens/LibraryScreen.js`)
  - `Profile` (`src/screens/ProfileScreen.js`)
- `RootStack` (Native Stack Navigator)
  - `MainTabs`
  - `Camera` (`src/screens/CameraScreen.js`)
  - `PageReview` (`src/screens/PageReviewScreen.js`)
  - `ConvertOptions` (`src/screens/ConvertOptionsScreen.js`)

### Expected End-to-End Flow vs Current Screens (Gap List)
| Expected Screen / Flow | Current Status | Notes / Gap vs Section 6 |
|---|---|---|
| **Home** | Implemented (`HomeScreen.js`) | Shows greeting, "Take photos" -> `Camera`, "Choose from gallery" -> `PageReview`, "Continue Draft", "Recent Notes" (`savedNotes`), "View register" -> `Library`. Needs `GET /v1/notes` & `GET /v1/topics`. |
| **Camera** | Implemented (`CameraScreen.js`) | Simulated viewfinder UI using sample URLs (`ASSETS.cameraFeedUri`). Needs real capture (`expo-image-picker`) returning `file://` URIs, with fallback for simulator/demo capture. |
| **Page review** | Implemented (`PageReviewScreen.js`) | Displays `capturedPages`, crop box handles, rotate, delete, retake, topic edit chip, "+ Add Photo", and "Continue to convert options". Needs `POST /v1/uploads/sign` + direct Storage `PUT` upload on continue. |
| **Convert options** | Implemented (`ConvertOptionsScreen.js`) | Collects `subject`, `topic`, `teacher`, `classSemester`, `date`, `handwriting` (`neat\|rounded\|quick`), `paper` (`ruled\|plain\|grid`), `ink` (`blue\|black`), `density` (`full\|summary\|qa`). **Gap**: `qa` in frontend maps to `key_points` in backend `notes_style`. Needs `POST /v1/topics` + `POST /v1/notes`. |
| **Processing** | Missing dedicated screen (currently `ActivityIndicator` + modal in `ConvertOptionsScreen`) | Needs polling `GET /v1/notes/:id` every 2s showing progress (`preparing`, `reading` `current/total`, `organising`, `writing`, `finalising`) until `ready` or `failed`. |
| **Result / Note detail** | Partial (inline preview modal in `ConvertOptionsScreen`) | Needs full `GET /v1/notes/:id` view displaying structured `content` blocks, flags (`unclear_text`, `low_confidence`, `possible_missing_content`), and actions: Edit text, Re-render, Regenerate, Download. |
| **Edit text** | Missing | Needs block editor calling `PATCH /v1/notes/:id/content` with `{ base_version, blocks }` and triggering re-render. |
| **Download** | Missing | Needs `POST /v1/notes/:id/exports` (`pdf`, `docx`, `png`) and opening/sharing signed `url`. |
| **Library** | Implemented (`LibraryScreen.js`) | Search & ink filter over `savedNotes`. Needs `GET /v1/notes` + `GET /v1/topics` + `DELETE /v1/notes/:id`. |
| **Profile** | Implemented (`ProfileScreen.js`) | Static teacher card, stats, switches, preset shortcut. Needs device info and `DELETE /v1/devices/me` ("Clear all my data"). |

## 3. Data Shapes & Mock Locations
- `src/data/mockNotes.js`: `INITIAL_CAPTURED_PAGES`, `RECENT_NOTES`, `REGISTER_ARCHIVE_NOTES`, `HANDWRITING_STYLES`, `PAPER_TYPES`, `INK_OPTIONS`, `DENSITY_MODES`.
- `src/context/NotesContext.js`: holds `capturedPages`, `selectedPageIndex`, `topicTitle`, `savedNotes`, `convertForm`.

## 4. Screen-to-Endpoint Mapping
- App bootstrap: `POST /v1/devices` (persisted via `expo-secure-store`)
- Home: `GET /v1/notes?limit=10`, `GET /v1/topics`
- PageReview / ConvertOptions: `POST /v1/uploads/sign` -> binary upload -> `POST /v1/topics` -> `POST /v1/notes`
- Processing: `GET /v1/notes/:id` (poll every 2s)
- Result / NoteDetail / EditText: `GET /v1/notes/:id`, `PATCH /v1/notes/:id/content`, `POST /v1/notes/:id/render`, `POST /v1/notes/:id/regenerate`
- Download: `POST /v1/notes/:id/exports`
- Library: `GET /v1/notes`, `GET /v1/topics`, `DELETE /v1/notes/:id`
- Profile: `DELETE /v1/devices/me`

