/**
 * Curated metadata layered on top of the generated RPC catalog.
 *
 * The catalog (src/api/generated/catalog.ts) guarantees *coverage* — every one of Kaggle's
 * 143 RPC methods is reachable. This file provides the *judgement*: short tool names,
 * descriptions that say what actually happens, which fields are truly required, and the
 * MCP behaviour hints (readOnly / destructive / idempotent).
 *
 * Required-field choices come from live probing (see docs/permissions.md): Kaggle answers
 * HTTP 400 with the offending field name when one is missing, so these are empirical, not guessed.
 */
import type { RpcMethod } from "../api/generated/catalog.js";

export interface ToolMeta {
  /** Short MCP name; falls back to kaggle_<domain>_<method_snake>. */
  name?: string;
  description?: string;
  /** Field names that must be provided. */
  required?: string[];
  /** Extra guidance appended to the description (enum values, gotchas, grants needed). */
  notes?: string;
  readOnly?: boolean;
  destructive?: boolean;
  idempotent?: boolean;
  /** Excluded from tools/list (still callable through kaggle_rpc). */
  hide?: boolean;
  /** Response is raw bytes (file/zip) — handled by the download plumbing. */
  binary?: boolean;
}

/** domain prefix used when auto-naming */
export const SERVICE_ALIAS: Record<string, string> = {
  "datasets.DatasetApiService": "datasets",
  "competitions.CompetitionApiService": "competitions",
  "competitions.HackathonApiService": "hackathon",
  "competitions.HackathonService": "hackathon",
  "kernels.KernelsApiService": "kernels",
  "models.ModelApiService": "models",
  "models.ModelProxyApiService": "models",
  "models.ModelService": "models",
  "discussions.DiscussionApiService": "discussions",
  "discussions.WriteUpsApiService": "discussions",
  "search.SearchApiService": "search",
  "security.OAuthService": "oauth",
  "security.IamService": "iam",
  "users.AccountService": "users",
  "users.GroupApiService": "groups",
  "blobs.BlobApiService": "blobs",
  "common.OperationsService": "operations",
  "agents.AgentsApiService": "agents",
  "agents.AgentExamService": "agents",
  "benchmarks.BenchmarksApiService": "benchmarks",
  "benchmarks.BenchmarkTasksApiService": "benchmarks",
  "education.EducationApiService": "education",
  "admin.InboxFileService": "admin",
};

export const TOOL_META: Record<string, ToolMeta> = {
  // ---------------------------------------------------------------- datasets
  "datasets.DatasetApiService/ListDatasets": {
    name: "kaggle_datasets_list",
    readOnly: true,
    description:
      "List/search Kaggle datasets. Works with any credential (even anonymous) because it is a public search endpoint.",
    notes:
      "group: DATASET_SELECTION_GROUP_PUBLIC (search everything) | _MY (yours) | _MY_PUBLIC | _MY_PRIVATE | _USER (needs `user`) | _UPVOTED | _BOOKMARKED | _COLLABORATION. sortBy: DATASET_SORT_BY_HOTTHEST|_VOTES|_UPDATED|_ACTIVE|_RELEVANCE|_USABILITY|_DOWNLOAD_COUNT|_NOTEBOOK_COUNT. size: _ALL|_SMALL|_MEDIUM|_LARGE. fileType: _ALL|_CSV|_SQLITE|_JSON|_BIG_QUERY|_PARQUET.",
  },
  "datasets.DatasetApiService/GetDataset": {
    name: "kaggle_datasets_get",
    readOnly: true,
    required: ["ownerSlug", "datasetSlug"],
    description: "Full dataset record: title, subtitle, description, license, files, versions, totalBytes, usability.",
    notes: "Needs the `datasets.get` grant — a plain kaggle.com/settings/api token is usually refused (403). See kaggle_permissions.",
  },
  "datasets.DatasetApiService/ListDatasetFiles": {
    name: "kaggle_datasets_files",
    readOnly: true,
    required: ["ownerSlug", "datasetSlug"],
    description: "Flat file list of a dataset (name, type, totalBytes, columns).",
    notes: "Needs `datasets.get`.",
  },
  "datasets.DatasetApiService/ListTreeDatasetFiles": {
    name: "kaggle_datasets_files_tree",
    readOnly: true,
    required: ["ownerSlug", "datasetSlug"],
    description: "Directory-tree view of a dataset (folders + files), for datasets uploaded with subfolders.",
  },
  "datasets.DatasetApiService/GetDatasetFilesSummary": {
    name: "kaggle_datasets_files_summary",
    readOnly: true,
    required: ["ownerSlug", "datasetSlug"],
    description: "Aggregate summary: file counts per extension, total size, column types.",
  },
  "datasets.DatasetApiService/GetDatasetMetadata": {
    name: "kaggle_datasets_metadata_get",
    readOnly: true,
    required: ["ownerSlug", "datasetSlug"],
    description: "Read the editable metadata (title, subtitle, description, isPrivate, keywords, licenses, collaborators).",
  },
  "datasets.DatasetApiService/UpdateDatasetMetadata": {
    name: "kaggle_datasets_metadata_update",
    required: ["ownerSlug", "datasetSlug", "settings"],
    description: "Update dataset metadata (title/subtitle/description/keywords/licenses/collaborators/isPrivate).",
    notes: "settings is the ApiDatasetSettings object; only the fields you send are changed.",
  },
  "datasets.DatasetApiService/GetDatasetStatus": {
    name: "kaggle_datasets_status",
    readOnly: true,
    required: ["ownerSlug", "datasetSlug"],
    description: "Processing status of the latest version (upload pipeline state).",
    notes: "status enum: NOT_YET_PERSISTED, BLOBS_RECEIVED, BLOBS_DECOMPRESSED, BLOBS_COPIED_TO_SDS, INDIVIDUAL_BLOBS_COMPRESSED, READY, FAILED, DELETED, REPROCESSING.",
  },
  "datasets.DatasetApiService/DownloadDataset": {
    hide: true,
    description: "Covered by the kaggle_datasets_download tool, which saves the bytes to disk and handles single files.",
  },
  "datasets.DatasetApiService/DownloadDatasetRaw": { hide: true, description: "Deprecated alias of DownloadDataset(raw=true)." },
  "datasets.DatasetApiService/CreateDataset": {
    name: "kaggle_datasets_create",
    idempotent: false,
    required: ["ownerSlug", "slug", "title", "licenseName"],
    description: "Create a new dataset. Kaggle rejects it unless `files` carries at least one uploaded blob token.",
    notes:
      "Prefer kaggle_datasets_upload which does StartBlobUpload → PUT → CreateDataset for a local folder. Kaggle's own error is 'Please upload at least one file'.",
  },
  "datasets.DatasetApiService/CreateDatasetVersion": {
    name: "kaggle_datasets_version_create",
    required: ["ownerSlug", "datasetSlug", "body"],
    description: "Publish a new version of an existing dataset from previously uploaded file tokens.",
    notes:
      "Prefer kaggle_datasets_upload (it does StartBlobUpload → PUT → CreateDatasetVersion for a local folder). body = { files:[{token,description,columns}], directories:[{token,directoryName}], subtitle, description, categoryIds, versionNotes }.",
  },
  "datasets.DatasetApiService/CreateDatasetVersionById": { hide: true },
  "datasets.DatasetApiService/DeleteDataset": {
    name: "kaggle_datasets_delete",
    destructive: true,
    required: ["ownerSlug", "datasetSlug"],
    description: "Delete a dataset. Irreversible.",
    notes: "Needs the `datasets.delete` grant; settings-page API tokens are commonly refused.",
  },
  "datasets.DatasetApiService/UploadDatasetFile": {
    hide: true,
    description: "Deprecated single-file upload; replaced by blobs.BlobApiService/StartBlobUpload.",
  },

  // ------------------------------------------------------------- competitions
  "competitions.CompetitionApiService/ListCompetitions": {
    name: "kaggle_competitions_list",
    readOnly: true,
    description: "List/search competitions (entry phase, deadline, reward, team count, your rank).",
    notes:
      "group: COMPETITION_LIST_TAB_GENERAL|_ENTERED|_COMMUNITY|_HOSTED|_UNLAUNCHED|_UNLAUNCHED_COMMUNITY|_EVERYTHING. sortBy: COMPETITION_SORT_BY_GROUPED|_BEST|_PRIZE|_EARLIEST_DEADLINE|_LATEST_DEADLINE|_NUMBER_OF_TEAMS|_RELEVANCE|_RECENTLY_CREATED.",
  },
  "competitions.CompetitionApiService/GetCompetition": {
    name: "kaggle_competitions_get",
    readOnly: true,
    required: ["competitionName"],
    description: "One competition: deadlines, metric, max submissions/day, team size, kernel-submission-only flag.",
    notes: "competitionName is the URL slug, e.g. `titanic`.",
  },
  "competitions.CompetitionApiService/ListDataFiles": {
    name: "kaggle_competitions_files",
    readOnly: true,
    required: ["competitionName"],
    description: "List the competition data files (name, size, creationDate).",
  },
  "competitions.CompetitionApiService/ListDataTreeFiles": {
    name: "kaggle_competitions_files_tree",
    readOnly: true,
    required: ["competitionName"],
    description: "Directory-tree listing of competition data (for multi-folder data).",
  },
  "competitions.CompetitionApiService/GetCompetitionDataFilesSummary": {
    name: "kaggle_competitions_files_summary",
    readOnly: true,
    required: ["competitionName"],
    description: "File/column summary of competition data.",
  },
  "competitions.CompetitionApiService/DownloadDataFile": {
    name: "kaggle_competitions_download_file",
    readOnly: true,
    binary: true,
    required: ["competitionName", "fileName"],
    description: "Download one competition data file (raw bytes).",
  },
  "competitions.CompetitionApiService/DownloadDataFiles": {
    name: "kaggle_competitions_download_all",
    readOnly: true,
    binary: true,
    required: ["competitionName"],
    description: "Download the whole competition data bundle as a zip (raw bytes).",
  },
  "competitions.CompetitionApiService/GetLeaderboard": {
    name: "kaggle_competitions_leaderboard",
    readOnly: true,
    required: ["competitionName"],
    description: "Public leaderboard rows (team, score, submission date). Paginated with pageSize/pageToken.",
    notes: "overridePublic=true also reveals private standings when you are entitled to them.",
  },
  "competitions.CompetitionApiService/DownloadLeaderboard": {
    name: "kaggle_competitions_leaderboard_download",
    readOnly: true,
    binary: true,
    required: ["competitionName"],
    description: "Full leaderboard as a CSV download.",
  },
  "competitions.CompetitionApiService/ListSubmissions": {
    name: "kaggle_competitions_submissions_list",
    readOnly: true,
    required: ["competitionName"],
    description: "Your submissions (and the team's) for a competition.",
    notes:
      "Kaggle answers 400 'You do not have a Team in this Competition' if you never joined — that is not an auth failure. group: SUBMISSION_GROUP_ALL|_SUCCESSFUL|_SELECTED; sortBy: _DATE|_NAME|_PUBLIC_SCORE|_PRIVATE_SCORE.",
  },
  "competitions.CompetitionApiService/GetSubmission": {
    name: "kaggle_competitions_submission_get",
    readOnly: true,
    required: ["ref"],
    description: "One submission by id/ref: status, scores, file name, description.",
  },
  "competitions.CompetitionApiService/DownloadSubmission": {
    name: "kaggle_competitions_submission_download",
    readOnly: true,
    binary: true,
    required: ["submissionId"],
    description: "Download the submitted file for a submission id.",
  },
  "competitions.CompetitionApiService/GetSubmissionLimits": {
    name: "kaggle_competitions_submission_limits",
    readOnly: true,
    required: ["competitionName"],
    description: "How many submissions you may still make today (numAllowedNow).",
  },
  "competitions.CompetitionApiService/StartSubmissionUpload": {
    name: "kaggle_competitions_submission_start_upload",
    required: ["competitionName", "fileName", "contentLength"],
    description: "Reserve an upload slot for a submission file → {token, createUrl}.",
    notes: "Then PUT the bytes to createUrl and call kaggle_competitions_submit. Prefer kaggle_competitions_submit_file which chains all three.",
  },
  "competitions.CompetitionApiService/CreateSubmission": {
    name: "kaggle_competitions_submit",
    required: ["competitionName", "blobFileTokens"],
    description: "Create a file submission from previously uploaded blob tokens.",
  },
  "competitions.CompetitionApiService/CreateCodeSubmission": {
    name: "kaggle_competitions_submit_kernel",
    required: ["competitionName", "kernelSlug"],
    description: "Submit a Kaggle notebook (kernel) output as your prediction.",
    notes: "kernelSlug is `owner/slug` or pass kernelOwner + kernelSlug; kernelVersion defaults to the latest.",
  },
  "competitions.CompetitionApiService/GetCompetitionSettings": {
    name: "kaggle_competitions_settings_get",
    readOnly: true,
    required: ["competitionName"],
    description: "Host-only competition settings.",
    notes: "Needs `competitions.getPrivate` — you must host the competition.",
  },
  "competitions.CompetitionApiService/UpdateCompetitionSettings": {
    name: "kaggle_competitions_settings_update",
    required: ["competitionName", "settings"],
    description: "Update host-side competition settings (send updateMask with the changed paths).",
  },
  "competitions.CompetitionApiService/ListCompetitionPages": {
    name: "kaggle_competitions_pages_list",
    readOnly: true,
    required: ["competitionName"],
    description: "List a competition's wiki-style pages (Overview, Rules, Evaluation, ...).",
  },
  "competitions.CompetitionApiService/CreateCompetitionPage": {
    name: "kaggle_competitions_pages_create",
    required: ["competitionName", "page"],
    description: "Create a competition page (host only).",
  },
  "competitions.CompetitionApiService/UpdateCompetitionPage": {
    name: "kaggle_competitions_pages_update",
    required: ["competitionName", "pageName", "page"],
    description: "Update a competition page body (host only).",
  },
  "competitions.CompetitionApiService/ListCompetitionHosts": {
    name: "kaggle_competitions_hosts",
    readOnly: true,
    required: ["competitionName"],
    description: "List the competition hosts.",
  },
  "competitions.CompetitionApiService/ListCompetitionJudges": {
    name: "kaggle_competitions_judges",
    readOnly: true,
    required: ["competitionName"],
    description: "List the competition judges.",
  },
  "competitions.CompetitionApiService/ListCompetitionTopics": {
    name: "kaggle_competitions_topics",
    readOnly: true,
    required: ["competitionName"],
    description: "Discussion topics of a competition.",
  },
  "competitions.CompetitionApiService/ListTopicMessages": {
    name: "kaggle_competitions_topic_messages",
    readOnly: true,
    required: ["competitionName", "topicId"],
    description: "Messages of one competition discussion topic.",
  },
  "competitions.CompetitionApiService/CreateCompetitionData": {
    name: "kaggle_competitions_data_create",
    required: ["competitionName", "files"],
    description: "Attach data to a (hackathon) competition you host, from uploaded blob tokens.",
  },
  "competitions.CompetitionApiService/CreateCompetition": {
    name: "kaggle_competitions_create",
    required: ["title"],
    description: "Create a competition (or clone one with cloneCompetitionId).",
    notes: "Host-side feature; requires the organisation/permission to create competitions.",
  },
  "competitions.CompetitionApiService/GetCompetitionSolutionStatus": {
    name: "kaggle_competitions_solution_status",
    readOnly: true,
    required: ["competitionName"],
    description: "Status of the published solution for a competition (host/judge only).",
  },
  "competitions.CompetitionApiService/ListTeamPublicSubmissions": {
    name: "kaggle_competitions_team_submissions",
    readOnly: true,
    required: ["teamId"],
    description: "Publicly visible submissions of a team.",
  },
  "competitions.CompetitionApiService/ListSubmissionEpisodes": {
    name: "kaggle_competitions_submission_episodes",
    readOnly: true,
    required: ["submissionId"],
    description: "Episodes (agent runs) recorded for a submission — simulational competitions.",
  },
  "competitions.CompetitionApiService/GetEpisodeReplay": {
    name: "kaggle_competitions_episode_replay",
    readOnly: true,
    required: ["episodeId"],
    description: "Replay payload of one episode.",
  },
  "competitions.CompetitionApiService/GetEpisodeAgentLogs": {
    name: "kaggle_competitions_episode_logs",
    readOnly: true,
    required: ["episodeId", "agentIndex"],
    description: "Logs of one agent inside an episode.",
  },

  // ---------------------------------------------------------------- kernels
  "kernels.KernelsApiService/ListKernels": {
    name: "kaggle_kernels_list",
    readOnly: true,
    description: "List/search notebooks. Filter by `user`, `search`, `competition`, `dataset`, `parentKernel`.",
    notes:
      "group: KERNELS_LIST_VIEW_TYPE_PROFILE (needs `user`) | _UPVOTED | _EVERYONE | _COLLABORATION | _FORK | _BOOKMARKED | _RECENTLY_VIEWED. sortBy: HOTNESS|VOTE_COUNT|DATE_RUN|DATE_CREATED|RELEVANCE|VIEW_COUNT|COMMENT_COUNT|SCORE_ASCENDING|SCORE_DESCENDING. kernelType: script|notebook; language: python|r|scala|rmarkdown|sql.",
  },
  "kernels.KernelsApiService/GetKernel": {
    name: "kaggle_kernels_get",
    readOnly: true,
    required: ["userName", "kernelSlug"],
    description: "Notebook metadata + source text + output files (this is `kaggle kernels pull`).",
    notes: "Needs the `kernels.get` grant.",
  },
  "kernels.KernelsApiService/ListKernelFiles": {
    name: "kaggle_kernels_files",
    readOnly: true,
    required: ["userName", "kernelSlug"],
    description: "Files inside a notebook (notebook source, .py export, outputs).",
  },
  "kernels.KernelsApiService/SaveKernel": {
    name: "kaggle_kernels_push",
    required: ["slug"],
    description: "Create or update a notebook. `slug` is `owner/kernel-slug`; set `newTitle` to rename.",
    notes:
      "text = the notebook JSON payload (ipynb) or script source; language python|r; kernelType script|notebook; datasetDataSources/kernelDataSources/competitionDataSources attach inputs; enableGpu/enableTpu/enableInternet; dockerImage + dockerImagePinningType; machineShape e.g. NVIDIAT4.",
  },
  "kernels.KernelsApiService/DeleteKernel": {
    name: "kaggle_kernels_delete",
    destructive: true,
    required: ["userName", "kernelSlug"],
    description: "Delete a notebook. Irreversible.",
  },
  "kernels.KernelsApiService/GetKernelSessionStatus": {
    name: "kaggle_kernels_status",
    readOnly: true,
    required: ["userName", "kernelSlug"],
    description: "Current run state of a notebook version (QUEUED/RUNNING/COMPLETE/ERROR).",
  },
  "kernels.KernelsApiService/CreateKernelSession": {
    name: "kaggle_kernels_session_create",
    required: ["slug"],
    description: "Start a remote execution session for a notebook.",
    notes: "machineShape: CPU_UP1_2CPU|CPU_UP1_8CPU|CPU_EXPERIMENTAL_X1|CPU_KAGGLE_LARGE_X86|NVIDIAT4|NVIDIAP100|NVIDIARTX2080|TPUV3|TPUV2; language python|r|scala.",
  },
  "kernels.KernelsApiService/CancelKernelSession": {
    name: "kaggle_kernels_session_cancel",
    destructive: true,
    required: ["kernelSessionId"],
    description: "Cancel a running notebook session.",
  },
  "kernels.KernelsApiService/ListKernelSessionOutput": {
    name: "kaggle_kernels_session_output_list",
    readOnly: true,
    description: "Output files produced by the latest session of a notebook.",
  },
  "kernels.KernelsApiService/GetKernelSessionLogsStream": {
    name: "kaggle_kernels_logs",
    readOnly: true,
    description: "Streamed execution logs of a notebook session.",
    notes: "Set waitForLogsUrlSeconds to keep the connection open while the session is still queued.",
  },
  "kernels.KernelsApiService/DownloadKernelOutput": {
    name: "kaggle_kernels_output_download",
    readOnly: true,
    binary: true,
    required: ["ownerSlug", "kernelSlug"],
    description: "Download one output file of a notebook (raw bytes).",
  },
  "kernels.KernelsApiService/DownloadKernelOutputZip": {
    name: "kaggle_kernels_output_download_zip",
    readOnly: true,
    binary: true,
    required: ["kernelSessionId"],
    description: "Download the whole output folder of a session as a zip.",
  },
  "kernels.KernelsApiService/GetAcceleratorQuotaStatistics": {
    name: "kaggle_kernels_quota",
    readOnly: true,
    description: "GPU/TPU/CPU quota usage, limits and reset time (this is `kaggle kernels status --quota`).",
  },

  // ----------------------------------------------------------------- models
  "models.ModelApiService/ListModels": {
    name: "kaggle_models_list",
    readOnly: true,
    description: "List/search published models. `owner` filters by user or organisation slug.",
    notes: "sortBy: LIST_MODELS_ORDER_BY_UNSPECIFIED|_HOTNESS|_DOWNLOAD_COUNT|_VOTE_COUNT|_NOTEBOOK_COUNT|_PUBLISH_TIME|_CREATE_TIME|_UPDATE_TIME.",
  },
  "models.ModelApiService/GetModel": {
    name: "kaggle_models_get",
    readOnly: true,
    required: ["ownerSlug", "modelSlug"],
    description: "One model with its instances.",
  },
  "models.ModelApiService/ListModelInstances": {
    name: "kaggle_models_instances_list",
    readOnly: true,
    required: ["ownerSlug", "modelSlug"],
    description: "Instances (variants) of a model.",
  },
  "models.ModelApiService/GetModelInstance": {
    name: "kaggle_models_instance_get",
    readOnly: true,
    required: ["ownerSlug", "modelSlug", "framework", "instanceSlug"],
    description: "One model instance.",
    notes: "framework: MODEL_FRAMEWORK_TENSOR_FLOW_2|PY_TORCH|JAX|FLAX|ONNX|OPENNNODEL|TRITON|SK_LEARN|XG_BOOST|LIGHT_GB_M|TF_LITE|TF_JS|PAX|MAX_TEXT|…",
  },
  "models.ModelApiService/ListModelInstanceVersions": {
    name: "kaggle_models_versions_list",
    readOnly: true,
    required: ["ownerSlug", "modelSlug", "framework", "instanceSlug"],
    description: "Versions of a model instance.",
  },
  "models.ModelApiService/ListModelInstanceVersionFiles": {
    name: "kaggle_models_version_files",
    readOnly: true,
    required: ["ownerSlug", "modelSlug", "framework", "instanceSlug"],
    description: "Files of a model instance version.",
  },
  "models.ModelApiService/DownloadModelInstanceVersion": {
    name: "kaggle_models_version_download",
    readOnly: true,
    binary: true,
    required: ["ownerSlug", "modelSlug", "framework", "instanceSlug"],
    description: "Download a model version file (path) or archive.",
  },
  "models.ModelApiService/CreateModel": {
    name: "kaggle_models_create",
    required: ["ownerSlug", "slug", "title"],
    description: "Create a model container.",
  },
  "models.ModelApiService/CreateModelInstance": {
    name: "kaggle_models_instance_create",
    required: ["ownerSlug", "modelSlug", "body"],
    description: "Add an instance to a model.",
    notes: "body = { instance: { slug, framework, overview, usage, licenseName, modelInstanceType, fineTunable, trainingData } }.",
  },
  "models.ModelApiService/CreateModelInstanceVersion": {
    name: "kaggle_models_version_create",
    required: ["ownerSlug", "modelSlug", "framework", "instanceSlug", "body"],
    description: "Publish a version of an instance from uploaded blob tokens.",
    notes: "Prefer kaggle_models_upload for a local folder. body = { versionNotes, files: [{ token }] }.",
  },
  "models.ModelApiService/UpdateModel": {
    name: "kaggle_models_update",
    required: ["ownerSlug", "modelSlug"],
    description: "Update model fields (list updateMask with the changed names).",
  },
  "models.ModelApiService/UpdateModelInstance": {
    name: "kaggle_models_instance_update",
    required: ["ownerSlug", "modelSlug", "framework", "instanceSlug"],
    description: "Update instance metadata (overview, usage, licenseName, fineTunable, modelInstanceType, …).",
  },
  "models.ModelApiService/DeleteModel": {
    name: "kaggle_models_delete",
    destructive: true,
    required: ["ownerSlug", "modelSlug"],
    description: "Delete a model. Irreversible.",
  },
  "models.ModelApiService/DeleteModelInstance": { name: "kaggle_models_instance_delete", destructive: true },
  "models.ModelApiService/DeleteModelInstanceVersion": { name: "kaggle_models_version_delete", destructive: true },
  "models.ModelApiService/ListModelGatingUserConsents": {
    name: "kaggle_models_consents_list",
    readOnly: true,
    required: ["ownerSlug", "modelSlug"],
    description: "Access requests for a gated model (author side).",
  },
  "models.ModelApiService/CreateModelSigningToken": { hide: true, description: "Model signing token issuer (advanced)." },
  "models.ModelApiService/Keys": { hide: true },
  "models.ModelApiService/WellKnowEndpoint": { hide: true },
  "models.ModelProxyApiService/CreateDefaultModelProxyToken": {
    name: "kaggle_models_proxy_token",
    description: "Short-lived token for the Kaggle OpenAI-compatible model proxy.",
  },
  "models.ModelProxyApiService/GetModelProxyQuotas": {
    name: "kaggle_models_proxy_quota",
    readOnly: true,
    description: "Model-proxy quota usage (daily/monthly refill).",
  },
  "models.ModelService/GetModelMetrics": {
    name: "kaggle_models_metrics",
    readOnly: true,
    required: ["ownerSlug", "modelSlug"],
    description: "Download/usage metrics for a model since startTime.",
  },

  // ------------------------------------------------------------- discussions
  "discussions.DiscussionApiService/ListForums": {
    name: "kaggle_discussions_forums",
    readOnly: true,
    description: "All forums (id, slug, name) — the entry point for discussion tools.",
  },
  "discussions.DiscussionApiService/ListTopics": {
    name: "kaggle_discussions_topics",
    readOnly: true,
    description: "Topics of a forum.",
    notes: "forumSlug e.g. `general`, `product-feedback`, `comp-titanic`. sortBy: TOPIC_LIST_SORT_BY_HOT|_TOP|_NEW|_RECENT|_ACTIVE|_RELEVANCE. group: _ALL|_OWNED|_UPVOTED|_BOOKMARKED|_MY_ACTIVITY|_DRAFTS.",
  },
  "discussions.DiscussionApiService/GetTopic": {
    name: "kaggle_discussions_topic_get",
    readOnly: true,
    required: ["id"],
    description: "One discussion topic with its first post.",
  },
  "discussions.DiscussionApiService/ListComments": {
    name: "kaggle_discussions_comments",
    readOnly: true,
    required: ["topicId"],
    description: "Comments of a topic.",
    notes: "sortBy: COMMENT_LIST_SORT_BY_HOT|_NEW|_OLD|_TOP.",
  },
  "discussions.DiscussionApiService/ListDatasetTopics": { name: "kaggle_discussions_dataset_topics", readOnly: true },
  "discussions.DiscussionApiService/ListKernelTopics": { name: "kaggle_discussions_kernel_topics", readOnly: true },
  "discussions.DiscussionApiService/ListModelTopics": { name: "kaggle_discussions_model_topics", readOnly: true },
  "discussions.DiscussionApiService/ListBenchmarkTopics": { name: "kaggle_discussions_benchmark_topics", readOnly: true },
  "discussions.WriteUpsApiService/GetResolvedWriteUpLinks": { hide: true },

  // ----------------------------------------------------------------- search
  "search.SearchApiService/ListEntities": {
    name: "kaggle_search_entities_rpc",
    readOnly: true,
    description:
      "Raw unified Kaggle search. Prefer the kaggle_search_entities tool: the query must be nested inside `filters`, and this endpoint answers HTTP 500 when it is passed at the top level.",
    notes: "Measured: {\"query\":\"x\"} -> 500; {\"filters\":{\"query\":\"x\"}} -> 200.",
  },

  // --------------------------------------------------------------- iam / groups
  "security.IamService/GetIamPolicy": {
    name: "kaggle_iam_get_policy",
    readOnly: true,
    required: ["resourceId"],
    description: "Read the IAM policy (who has which role) of a Kaggle resource id.",
  },
  "security.IamService/SetIamPolicy": {
    name: "kaggle_iam_set_policy",
    destructive: true,
    required: ["resourceId", "policy"],
    description: "Replace the IAM policy of a resource — this is dataset/model sharing management.",
    notes: "Get the resourceId from kaggle_datasets_get (id field). policy = { bindings: [{ role, members: ['user:NAME'] }] }.",
  },
  "users.GroupApiService/ListSynchronizedGroupMemberships": {
    name: "kaggle_groups_memberships_synced",
    readOnly: true,
    description: "Synchronised (SSO/SCIM) group memberships for a group slug.",
  },
  "users.GroupApiService/ListUserManagedGroupMemberships": {
    name: "kaggle_groups_memberships_managed",
    readOnly: true,
    description: "Groups whose membership you manage.",
  },
  "admin.InboxFileService/CreateInboxFile": { hide: true },
  "education.EducationApiService/TrackExerciseInteraction": { hide: true },
  "blobs.BlobApiService/StartBlobUpload": {
    name: "kaggle_blob_start_upload",
    required: ["type", "name", "contentLength"],
    description: "Reserve an upload slot → {token, createUrl}; PUT the file then reference the token.",
    notes: "type: DATASET | MODEL | INBOX | COMPETITION_SOLUTION.",
  },
};

export const READ_PREFIXES = ["List", "Get", "View", "Search", "Keys", "Download", "Read"];
export const WRITE_PREFIXES = ["Create", "Update", "Save", "Set", "Delete", "Expire", "Cancel", "Complete", "Push", "Publish", "Reprocess"];
export const DESTRUCTIVE_PREFIXES = ["Delete", "Expire", "Cancel", "Set"];

/** kaggle_datasets_list style fallback name for a method without a curated entry. */
export function autoToolName(rpc: string, meta: RpcMethod): string {
  const alias = SERVICE_ALIAS[meta.service] ?? meta.service.split(".")[0];
  const snake = meta.method
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
  return `kaggle_${alias}_${snake}`;
}
