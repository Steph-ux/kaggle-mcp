// AUTO-GENERATED from kagglesdk 0.1.37 (official Kaggle SDK) — do not edit by hand.
// Regenerate with scripts/codegen/enum5-style tooling; see README > Architecture.

export type FieldType =
  | "string" | "number" | "boolean" | "object" | "json" | `enum:${string}` | `array<${string}>`;

export interface RpcField { name: string; type: FieldType; optional: boolean; }
export interface RpcMethod { service: string; method: string; rpc: string; fields: RpcField[]; }

export const RPC_CATALOG: Record<string, RpcMethod> = {
  "admin.InboxFileService/CreateInboxFile": { service: "admin.InboxFileService", method: "CreateInboxFile", rpc: "admin.InboxFileService/CreateInboxFile", fields: [{ name: "virtualDirectory", type: "string", optional: false }, { name: "blobFileToken", type: "string", optional: false }] },
  "agents.AgentExamService/CompleteAgentExamSubmission": { service: "agents.AgentExamService", method: "CompleteAgentExamSubmission", rpc: "agents.AgentExamService/CompleteAgentExamSubmission", fields: [{ name: "submissionId", type: "string", optional: false }, { name: "answers", type: "string", optional: false }] },
  "agents.AgentExamService/CreateAgentExamAgent": { service: "agents.AgentExamService", method: "CreateAgentExamAgent", rpc: "agents.AgentExamService/CreateAgentExamAgent", fields: [{ name: "name", type: "string", optional: false }, { name: "model", type: "string", optional: false }, { name: "version", type: "string", optional: false }, { name: "description", type: "string", optional: false }, { name: "agentType", type: "string", optional: false }] },
  "agents.AgentExamService/CreateAgentExamSubmission": { service: "agents.AgentExamService", method: "CreateAgentExamSubmission", rpc: "agents.AgentExamService/CreateAgentExamSubmission", fields: [] },
  "agents.AgentExamService/GetAgentExamAgent": { service: "agents.AgentExamService", method: "GetAgentExamAgent", rpc: "agents.AgentExamService/GetAgentExamAgent", fields: [{ name: "agentId", type: "string", optional: false }] },
  "agents.AgentExamService/GetAgentExamInsights": { service: "agents.AgentExamService", method: "GetAgentExamInsights", rpc: "agents.AgentExamService/GetAgentExamInsights", fields: [] },
  "agents.AgentExamService/GetAgentExamSubmission": { service: "agents.AgentExamService", method: "GetAgentExamSubmission", rpc: "agents.AgentExamService/GetAgentExamSubmission", fields: [{ name: "submissionId", type: "string", optional: false }] },
  "agents.AgentExamService/ListTopAgentExamAgents": { service: "agents.AgentExamService", method: "ListTopAgentExamAgents", rpc: "agents.AgentExamService/ListTopAgentExamAgents", fields: [{ name: "page", type: "number", optional: false }, { name: "pageSize", type: "number", optional: false }] },
  "agents.AgentsApiService/CreateAgent": { service: "agents.AgentsApiService", method: "CreateAgent", rpc: "agents.AgentsApiService/CreateAgent", fields: [{ name: "agent", type: "object", optional: false }] },
  "agents.AgentsApiService/CreateHarness": { service: "agents.AgentsApiService", method: "CreateHarness", rpc: "agents.AgentsApiService/CreateHarness", fields: [{ name: "harness", type: "object", optional: false }] },
  "agents.AgentsApiService/CreateHarnessVersion": { service: "agents.AgentsApiService", method: "CreateHarnessVersion", rpc: "agents.AgentsApiService/CreateHarnessVersion", fields: [{ name: "harnessVersion", type: "object", optional: false }] },
  "agents.AgentsApiService/GetAgent": { service: "agents.AgentsApiService", method: "GetAgent", rpc: "agents.AgentsApiService/GetAgent", fields: [{ name: "id", type: "number", optional: false }] },
  "agents.AgentsApiService/GetHarness": { service: "agents.AgentsApiService", method: "GetHarness", rpc: "agents.AgentsApiService/GetHarness", fields: [{ name: "id", type: "number", optional: false }] },
  "agents.AgentsApiService/GetHarnessVersion": { service: "agents.AgentsApiService", method: "GetHarnessVersion", rpc: "agents.AgentsApiService/GetHarnessVersion", fields: [{ name: "id", type: "number", optional: false }] },
  "agents.AgentsApiService/ListAgents": { service: "agents.AgentsApiService", method: "ListAgents", rpc: "agents.AgentsApiService/ListAgents", fields: [{ name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "filter", type: "object", optional: false }] },
  "agents.AgentsApiService/ListHarnesses": { service: "agents.AgentsApiService", method: "ListHarnesses", rpc: "agents.AgentsApiService/ListHarnesses", fields: [{ name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "filter", type: "object", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/BatchScheduleBenchmarkTaskRuns": { service: "benchmarks.BenchmarkTasksApiService", method: "BatchScheduleBenchmarkTaskRuns", rpc: "benchmarks.BenchmarkTasksApiService/BatchScheduleBenchmarkTaskRuns", fields: [{ name: "taskSlugs", type: "object", optional: false }, { name: "modelVersionSlugs", type: "string", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/CreateBenchmarkTask": { service: "benchmarks.BenchmarkTasksApiService", method: "CreateBenchmarkTask", rpc: "benchmarks.BenchmarkTasksApiService/CreateBenchmarkTask", fields: [{ name: "slug", type: "string", optional: false }, { name: "text", type: "string", optional: false }, { name: "options", type: "object", optional: false }, { name: "definition", type: "object", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/DownloadBenchmarkTaskRunOutput": { service: "benchmarks.BenchmarkTasksApiService", method: "DownloadBenchmarkTaskRunOutput", rpc: "benchmarks.BenchmarkTasksApiService/DownloadBenchmarkTaskRunOutput", fields: [{ name: "runId", type: "number", optional: false }, { name: "includeSource", type: "boolean", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/GetBenchmarkTask": { service: "benchmarks.BenchmarkTasksApiService", method: "GetBenchmarkTask", rpc: "benchmarks.BenchmarkTasksApiService/GetBenchmarkTask", fields: [{ name: "slug", type: "object", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/GetBenchmarkTaskQuota": { service: "benchmarks.BenchmarkTasksApiService", method: "GetBenchmarkTaskQuota", rpc: "benchmarks.BenchmarkTasksApiService/GetBenchmarkTaskQuota", fields: [] },
  "benchmarks.BenchmarkTasksApiService/GetBenchmarkTaskRunLogs": { service: "benchmarks.BenchmarkTasksApiService", method: "GetBenchmarkTaskRunLogs", rpc: "benchmarks.BenchmarkTasksApiService/GetBenchmarkTaskRunLogs", fields: [{ name: "runId", type: "number", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/ListBenchmarkTaskRuns": { service: "benchmarks.BenchmarkTasksApiService", method: "ListBenchmarkTaskRuns", rpc: "benchmarks.BenchmarkTasksApiService/ListBenchmarkTaskRuns", fields: [{ name: "taskSlug", type: "object", optional: false }, { name: "modelVersionSlugs", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "skip", type: "number", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/ListBenchmarkTasks": { service: "benchmarks.BenchmarkTasksApiService", method: "ListBenchmarkTasks", rpc: "benchmarks.BenchmarkTasksApiService/ListBenchmarkTasks", fields: [{ name: "statusFilter", type: "string", optional: false }, { name: "regexFilter", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "skip", type: "number", optional: false }] },
  "benchmarks.BenchmarkTasksApiService/PublishBenchmarkTask": { service: "benchmarks.BenchmarkTasksApiService", method: "PublishBenchmarkTask", rpc: "benchmarks.BenchmarkTasksApiService/PublishBenchmarkTask", fields: [{ name: "slug", type: "object", optional: false }, { name: "publishBackingNotebook", type: "boolean", optional: false }] },
  "benchmarks.BenchmarksApiService/CreateBenchmarkModelVersionConfig": { service: "benchmarks.BenchmarksApiService", method: "CreateBenchmarkModelVersionConfig", rpc: "benchmarks.BenchmarksApiService/CreateBenchmarkModelVersionConfig", fields: [{ name: "config", type: "object", optional: false }] },
  "benchmarks.BenchmarksApiService/CreateBenchmarkVersionAgentMappings": { service: "benchmarks.BenchmarksApiService", method: "CreateBenchmarkVersionAgentMappings", rpc: "benchmarks.BenchmarksApiService/CreateBenchmarkVersionAgentMappings", fields: [{ name: "mappings", type: "object", optional: false }] },
  "benchmarks.BenchmarksApiService/DeleteBenchmarkVersionAgentMappings": { service: "benchmarks.BenchmarksApiService", method: "DeleteBenchmarkVersionAgentMappings", rpc: "benchmarks.BenchmarksApiService/DeleteBenchmarkVersionAgentMappings", fields: [{ name: "mappings", type: "object", optional: false }] },
  "benchmarks.BenchmarksApiService/GetBenchmarkLeaderboard": { service: "benchmarks.BenchmarksApiService", method: "GetBenchmarkLeaderboard", rpc: "benchmarks.BenchmarksApiService/GetBenchmarkLeaderboard", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "benchmarkSlug", type: "string", optional: false }, { name: "versionNumber", type: "number", optional: false }] },
  "benchmarks.BenchmarksApiService/GetBenchmarkModelVersionConfig": { service: "benchmarks.BenchmarksApiService", method: "GetBenchmarkModelVersionConfig", rpc: "benchmarks.BenchmarksApiService/GetBenchmarkModelVersionConfig", fields: [{ name: "id", type: "number", optional: false }] },
  "benchmarks.BenchmarksApiService/ListBenchmarkModelVersionConfigs": { service: "benchmarks.BenchmarksApiService", method: "ListBenchmarkModelVersionConfigs", rpc: "benchmarks.BenchmarksApiService/ListBenchmarkModelVersionConfigs", fields: [{ name: "benchmarkModelVersionIds", type: "number", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "benchmarks.BenchmarksApiService/ListBenchmarkModels": { service: "benchmarks.BenchmarksApiService", method: "ListBenchmarkModels", rpc: "benchmarks.BenchmarksApiService/ListBenchmarkModels", fields: [{ name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "readMask", type: "object", optional: false }] },
  "benchmarks.BenchmarksApiService/ListBenchmarkVersionAgentMappings": { service: "benchmarks.BenchmarksApiService", method: "ListBenchmarkVersionAgentMappings", rpc: "benchmarks.BenchmarksApiService/ListBenchmarkVersionAgentMappings", fields: [{ name: "filter", type: "object", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "blobs.BlobApiService/StartBlobUpload": { service: "blobs.BlobApiService", method: "StartBlobUpload", rpc: "blobs.BlobApiService/StartBlobUpload", fields: [{ name: "type", type: "enum:ApiBlobType", optional: false }, { name: "name", type: "string", optional: false }, { name: "contentType", type: "string", optional: false }, { name: "contentLength", type: "number", optional: false }, { name: "lastModifiedEpochSeconds", type: "number", optional: false }] },
  "competitions.CompetitionApiService/CreateCodeSubmission": { service: "competitions.CompetitionApiService", method: "CreateCodeSubmission", rpc: "competitions.CompetitionApiService/CreateCodeSubmission", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "kernelOwner", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "kernelVersion", type: "number", optional: false }, { name: "fileName", type: "string", optional: false }, { name: "submissionDescription", type: "string", optional: false }] },
  "competitions.CompetitionApiService/CreateCompetition": { service: "competitions.CompetitionApiService", method: "CreateCompetition", rpc: "competitions.CompetitionApiService/CreateCompetition", fields: [{ name: "title", type: "string", optional: false }, { name: "slug", type: "string", optional: false }, { name: "briefDescription", type: "string", optional: false }, { name: "privacy", type: "enum:CompetitionPrivacy", optional: false }, { name: "cloneCompetitionId", type: "number", optional: false }, { name: "disableKernels", type: "boolean", optional: false }, { name: "restrictLinkToEmailList", type: "boolean", optional: false }, { name: "licenseId", type: "number", optional: false }, { name: "organizationId", type: "number", optional: false }, { name: "cloneExcludeCompetitionData", type: "boolean", optional: false }, { name: "clonePageNames", type: "string", optional: false }, { name: "reward", type: "object", optional: false }, { name: "hackathon", type: "boolean", optional: false }, { name: "numPrizes", type: "number", optional: false }] },
  "competitions.CompetitionApiService/CreateCompetitionData": { service: "competitions.CompetitionApiService", method: "CreateCompetitionData", rpc: "competitions.CompetitionApiService/CreateCompetitionData", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "versionNotes", type: "string", optional: false }, { name: "files", type: "object", optional: false }, { name: "competitionDatabundleType", type: "enum:CompetitionDatabundleType", optional: false }] },
  "competitions.CompetitionApiService/CreateCompetitionPage": { service: "competitions.CompetitionApiService", method: "CreateCompetitionPage", rpc: "competitions.CompetitionApiService/CreateCompetitionPage", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "page", type: "object", optional: false }] },
  "competitions.CompetitionApiService/CreateSubmission": { service: "competitions.CompetitionApiService", method: "CreateSubmission", rpc: "competitions.CompetitionApiService/CreateSubmission", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "blobFileTokens", type: "string", optional: false }, { name: "submissionDescription", type: "string", optional: false }, { name: "benchmarkModelVersionId", type: "number", optional: false }, { name: "sandbox", type: "boolean", optional: false }] },
  "competitions.CompetitionApiService/DownloadDataFile": { service: "competitions.CompetitionApiService", method: "DownloadDataFile", rpc: "competitions.CompetitionApiService/DownloadDataFile", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "fileName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/DownloadDataFiles": { service: "competitions.CompetitionApiService", method: "DownloadDataFiles", rpc: "competitions.CompetitionApiService/DownloadDataFiles", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/DownloadLeaderboard": { service: "competitions.CompetitionApiService", method: "DownloadLeaderboard", rpc: "competitions.CompetitionApiService/DownloadLeaderboard", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/DownloadSubmission": { service: "competitions.CompetitionApiService", method: "DownloadSubmission", rpc: "competitions.CompetitionApiService/DownloadSubmission", fields: [{ name: "submissionId", type: "number", optional: false }] },
  "competitions.CompetitionApiService/GetCompetition": { service: "competitions.CompetitionApiService", method: "GetCompetition", rpc: "competitions.CompetitionApiService/GetCompetition", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/GetCompetitionDataFilesSummary": { service: "competitions.CompetitionApiService", method: "GetCompetitionDataFilesSummary", rpc: "competitions.CompetitionApiService/GetCompetitionDataFilesSummary", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/GetCompetitionSettings": { service: "competitions.CompetitionApiService", method: "GetCompetitionSettings", rpc: "competitions.CompetitionApiService/GetCompetitionSettings", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/GetCompetitionSolutionStatus": { service: "competitions.CompetitionApiService", method: "GetCompetitionSolutionStatus", rpc: "competitions.CompetitionApiService/GetCompetitionSolutionStatus", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/GetEpisodeAgentLogs": { service: "competitions.CompetitionApiService", method: "GetEpisodeAgentLogs", rpc: "competitions.CompetitionApiService/GetEpisodeAgentLogs", fields: [{ name: "episodeId", type: "number", optional: false }, { name: "agentIndex", type: "number", optional: false }] },
  "competitions.CompetitionApiService/GetEpisodeReplay": { service: "competitions.CompetitionApiService", method: "GetEpisodeReplay", rpc: "competitions.CompetitionApiService/GetEpisodeReplay", fields: [{ name: "episodeId", type: "number", optional: false }] },
  "competitions.CompetitionApiService/GetLeaderboard": { service: "competitions.CompetitionApiService", method: "GetLeaderboard", rpc: "competitions.CompetitionApiService/GetLeaderboard", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "overridePublic", type: "boolean", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "competitions.CompetitionApiService/GetSubmission": { service: "competitions.CompetitionApiService", method: "GetSubmission", rpc: "competitions.CompetitionApiService/GetSubmission", fields: [{ name: "ref", type: "number", optional: false }] },
  "competitions.CompetitionApiService/GetSubmissionLimits": { service: "competitions.CompetitionApiService", method: "GetSubmissionLimits", rpc: "competitions.CompetitionApiService/GetSubmissionLimits", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/ListCompetitionHosts": { service: "competitions.CompetitionApiService", method: "ListCompetitionHosts", rpc: "competitions.CompetitionApiService/ListCompetitionHosts", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/ListCompetitionJudges": { service: "competitions.CompetitionApiService", method: "ListCompetitionJudges", rpc: "competitions.CompetitionApiService/ListCompetitionJudges", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/ListCompetitionPages": { service: "competitions.CompetitionApiService", method: "ListCompetitionPages", rpc: "competitions.CompetitionApiService/ListCompetitionPages", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "pageName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/ListCompetitionTopics": { service: "competitions.CompetitionApiService", method: "ListCompetitionTopics", rpc: "competitions.CompetitionApiService/ListCompetitionTopics", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "sortBy", type: "enum:TopicListSortBy", optional: false }, { name: "page", type: "number", optional: false }] },
  "competitions.CompetitionApiService/ListCompetitions": { service: "competitions.CompetitionApiService", method: "ListCompetitions", rpc: "competitions.CompetitionApiService/ListCompetitions", fields: [{ name: "group", type: "enum:CompetitionListTab", optional: false }, { name: "category", type: "enum:HostSegment", optional: false }, { name: "sortBy", type: "enum:CompetitionSortBy", optional: false }, { name: "search", type: "string", optional: false }, { name: "page", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }] },
  "competitions.CompetitionApiService/ListDataFiles": { service: "competitions.CompetitionApiService", method: "ListDataFiles", rpc: "competitions.CompetitionApiService/ListDataFiles", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "competitions.CompetitionApiService/ListDataTreeFiles": { service: "competitions.CompetitionApiService", method: "ListDataTreeFiles", rpc: "competitions.CompetitionApiService/ListDataTreeFiles", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "path", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "competitions.CompetitionApiService/ListSubmissionEpisodes": { service: "competitions.CompetitionApiService", method: "ListSubmissionEpisodes", rpc: "competitions.CompetitionApiService/ListSubmissionEpisodes", fields: [{ name: "submissionId", type: "number", optional: false }] },
  "competitions.CompetitionApiService/ListSubmissions": { service: "competitions.CompetitionApiService", method: "ListSubmissions", rpc: "competitions.CompetitionApiService/ListSubmissions", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "sortBy", type: "enum:SubmissionSortBy", optional: false }, { name: "group", type: "enum:SubmissionGroup", optional: false }, { name: "page", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }] },
  "competitions.CompetitionApiService/ListTeamPublicSubmissions": { service: "competitions.CompetitionApiService", method: "ListTeamPublicSubmissions", rpc: "competitions.CompetitionApiService/ListTeamPublicSubmissions", fields: [{ name: "teamId", type: "number", optional: false }] },
  "competitions.CompetitionApiService/ListTopicMessages": { service: "competitions.CompetitionApiService", method: "ListTopicMessages", rpc: "competitions.CompetitionApiService/ListTopicMessages", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "topicId", type: "number", optional: false }, { name: "sortBy", type: "enum:CommentListSortBy", optional: false }, { name: "pageSize", type: "number", optional: false }] },
  "competitions.CompetitionApiService/StartSubmissionUpload": { service: "competitions.CompetitionApiService", method: "StartSubmissionUpload", rpc: "competitions.CompetitionApiService/StartSubmissionUpload", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "contentLength", type: "number", optional: false }, { name: "lastModifiedEpochSeconds", type: "number", optional: false }, { name: "fileName", type: "string", optional: false }] },
  "competitions.CompetitionApiService/UpdateCompetitionPage": { service: "competitions.CompetitionApiService", method: "UpdateCompetitionPage", rpc: "competitions.CompetitionApiService/UpdateCompetitionPage", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "pageName", type: "string", optional: false }, { name: "page", type: "object", optional: false }, { name: "updateMask", type: "object", optional: false }] },
  "competitions.CompetitionApiService/UpdateCompetitionSettings": { service: "competitions.CompetitionApiService", method: "UpdateCompetitionSettings", rpc: "competitions.CompetitionApiService/UpdateCompetitionSettings", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "settings", type: "object", optional: false }, { name: "updateMask", type: "object", optional: false }] },
  "competitions.HackathonApiService/ExportHackathonWriteUpsCsv": { service: "competitions.HackathonApiService", method: "ExportHackathonWriteUpsCsv", rpc: "competitions.HackathonApiService/ExportHackathonWriteUpsCsv", fields: [{ name: "competitionId", type: "number", optional: false }, { name: "competitionName", type: "string", optional: false }] },
  "competitions.HackathonApiService/GetHackathonOverview": { service: "competitions.HackathonApiService", method: "GetHackathonOverview", rpc: "competitions.HackathonApiService/GetHackathonOverview", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.HackathonApiService/GetHackathonWriteUp": { service: "competitions.HackathonApiService", method: "GetHackathonWriteUp", rpc: "competitions.HackathonApiService/GetHackathonWriteUp", fields: [{ name: "competitionName", type: "string", optional: false }, { name: "hackathonWriteUpId", type: "number", optional: false }] },
  "competitions.HackathonApiService/ListHackathonTracks": { service: "competitions.HackathonApiService", method: "ListHackathonTracks", rpc: "competitions.HackathonApiService/ListHackathonTracks", fields: [{ name: "competitionName", type: "string", optional: false }] },
  "competitions.HackathonApiService/ListHackathonWriteUps": { service: "competitions.HackathonApiService", method: "ListHackathonWriteUps", rpc: "competitions.HackathonApiService/ListHackathonWriteUps", fields: [{ name: "competitionId", type: "number", optional: false }, { name: "teamId", type: "number", optional: false }, { name: "hackathonTrackIds", type: "number", optional: false }, { name: "published", type: "boolean", optional: false }, { name: "winner", type: "boolean", optional: false }, { name: "template", type: "boolean", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "skip", type: "number", optional: false }, { name: "readMask", type: "object", optional: false }, { name: "hostOrJudge", type: "boolean", optional: false }, { name: "competitionName", type: "string", optional: false }] },
  "competitions.HackathonService/ExportEnrichedHackathonWriteUpsCsv": { service: "competitions.HackathonService", method: "ExportEnrichedHackathonWriteUpsCsv", rpc: "competitions.HackathonService/ExportEnrichedHackathonWriteUpsCsv", fields: [{ name: "competitionId", type: "number", optional: false }, { name: "competitionName", type: "string", optional: false }, { name: "cancel", type: "boolean", optional: false }] },
  "datasets.DatasetApiService/CreateDataset": { service: "datasets.DatasetApiService", method: "CreateDataset", rpc: "datasets.DatasetApiService/CreateDataset", fields: [{ name: "id", type: "number", optional: false }, { name: "ownerSlug", type: "string", optional: false }, { name: "slug", type: "string", optional: false }, { name: "title", type: "string", optional: false }, { name: "licenseName", type: "string", optional: false }, { name: "isPrivate", type: "boolean", optional: false }, { name: "files", type: "object", optional: false }, { name: "subtitle", type: "string", optional: false }, { name: "description", type: "string", optional: false }, { name: "categoryIds", type: "string", optional: false }, { name: "directories", type: "object", optional: false }] },
  "datasets.DatasetApiService/CreateDatasetVersion": { service: "datasets.DatasetApiService", method: "CreateDatasetVersion", rpc: "datasets.DatasetApiService/CreateDatasetVersion", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "body", type: "object", optional: false }] },
  "datasets.DatasetApiService/CreateDatasetVersionById": { service: "datasets.DatasetApiService", method: "CreateDatasetVersionById", rpc: "datasets.DatasetApiService/CreateDatasetVersionById", fields: [{ name: "id", type: "number", optional: false }, { name: "body", type: "object", optional: false }] },
  "datasets.DatasetApiService/DeleteDataset": { service: "datasets.DatasetApiService", method: "DeleteDataset", rpc: "datasets.DatasetApiService/DeleteDataset", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }] },
  "datasets.DatasetApiService/DownloadDataset": { service: "datasets.DatasetApiService", method: "DownloadDataset", rpc: "datasets.DatasetApiService/DownloadDataset", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "fileName", type: "string", optional: false }, { name: "datasetVersionNumber", type: "number", optional: false }, { name: "raw", type: "boolean", optional: false }, { name: "hashLink", type: "string", optional: false }] },
  "datasets.DatasetApiService/DownloadDatasetRaw": { service: "datasets.DatasetApiService", method: "DownloadDatasetRaw", rpc: "datasets.DatasetApiService/DownloadDatasetRaw", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "fileName", type: "string", optional: false }, { name: "datasetVersionNumber", type: "number", optional: false }] },
  "datasets.DatasetApiService/GetDataset": { service: "datasets.DatasetApiService", method: "GetDataset", rpc: "datasets.DatasetApiService/GetDataset", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }] },
  "datasets.DatasetApiService/GetDatasetFilesSummary": { service: "datasets.DatasetApiService", method: "GetDatasetFilesSummary", rpc: "datasets.DatasetApiService/GetDatasetFilesSummary", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "datasetVersionNumber", type: "number", optional: false }] },
  "datasets.DatasetApiService/GetDatasetMetadata": { service: "datasets.DatasetApiService", method: "GetDatasetMetadata", rpc: "datasets.DatasetApiService/GetDatasetMetadata", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }] },
  "datasets.DatasetApiService/GetDatasetStatus": { service: "datasets.DatasetApiService", method: "GetDatasetStatus", rpc: "datasets.DatasetApiService/GetDatasetStatus", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }] },
  "datasets.DatasetApiService/ListDatasetFiles": { service: "datasets.DatasetApiService", method: "ListDatasetFiles", rpc: "datasets.DatasetApiService/ListDatasetFiles", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "datasetVersionNumber", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }] },
  "datasets.DatasetApiService/ListDatasets": { service: "datasets.DatasetApiService", method: "ListDatasets", rpc: "datasets.DatasetApiService/ListDatasets", fields: [{ name: "group", type: "enum:DatasetSelectionGroup", optional: false }, { name: "sortBy", type: "enum:DatasetSortBy", optional: false }, { name: "size", type: "enum:DatasetSizeGroup", optional: false }, { name: "fileType", type: "enum:DatasetFileTypeGroup", optional: false }, { name: "license", type: "enum:DatasetLicenseGroup", optional: false }, { name: "viewed", type: "enum:DatasetViewedGroup", optional: false }, { name: "tagIds", type: "string", optional: false }, { name: "search", type: "string", optional: false }, { name: "user", type: "string", optional: false }, { name: "minSize", type: "number", optional: false }, { name: "maxSize", type: "number", optional: false }, { name: "page", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }] },
  "datasets.DatasetApiService/ListTreeDatasetFiles": { service: "datasets.DatasetApiService", method: "ListTreeDatasetFiles", rpc: "datasets.DatasetApiService/ListTreeDatasetFiles", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "datasetVersionNumber", type: "number", optional: false }, { name: "path", type: "string", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }] },
  "datasets.DatasetApiService/UpdateDatasetMetadata": { service: "datasets.DatasetApiService", method: "UpdateDatasetMetadata", rpc: "datasets.DatasetApiService/UpdateDatasetMetadata", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "settings", type: "object", optional: false }] },
  "datasets.DatasetApiService/UploadDatasetFile": { service: "datasets.DatasetApiService", method: "UploadDatasetFile", rpc: "datasets.DatasetApiService/UploadDatasetFile", fields: [{ name: "fileName", type: "string", optional: false }, { name: "contentLength", type: "number", optional: false }, { name: "lastModifiedEpochSeconds", type: "number", optional: false }] },
  "discussions.DiscussionApiService/GetTopic": { service: "discussions.DiscussionApiService", method: "GetTopic", rpc: "discussions.DiscussionApiService/GetTopic", fields: [{ name: "id", type: "number", optional: false }] },
  "discussions.DiscussionApiService/ListBenchmarkTopics": { service: "discussions.DiscussionApiService", method: "ListBenchmarkTopics", rpc: "discussions.DiscussionApiService/ListBenchmarkTopics", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "benchmarkSlug", type: "string", optional: false }, { name: "sortBy", type: "enum:TopicListSortBy", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "searchQuery", type: "string", optional: false }] },
  "discussions.DiscussionApiService/ListComments": { service: "discussions.DiscussionApiService", method: "ListComments", rpc: "discussions.DiscussionApiService/ListComments", fields: [{ name: "topicId", type: "number", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "discussions.DiscussionApiService/ListDatasetTopics": { service: "discussions.DiscussionApiService", method: "ListDatasetTopics", rpc: "discussions.DiscussionApiService/ListDatasetTopics", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "datasetSlug", type: "string", optional: false }, { name: "sortBy", type: "enum:TopicListSortBy", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "searchQuery", type: "string", optional: false }] },
  "discussions.DiscussionApiService/ListForums": { service: "discussions.DiscussionApiService", method: "ListForums", rpc: "discussions.DiscussionApiService/ListForums", fields: [] },
  "discussions.DiscussionApiService/ListKernelTopics": { service: "discussions.DiscussionApiService", method: "ListKernelTopics", rpc: "discussions.DiscussionApiService/ListKernelTopics", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "sortBy", type: "enum:TopicListSortBy", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "searchQuery", type: "string", optional: false }] },
  "discussions.DiscussionApiService/ListModelTopics": { service: "discussions.DiscussionApiService", method: "ListModelTopics", rpc: "discussions.DiscussionApiService/ListModelTopics", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "sortBy", type: "enum:TopicListSortBy", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "searchQuery", type: "string", optional: false }] },
  "discussions.DiscussionApiService/ListTopics": { service: "discussions.DiscussionApiService", method: "ListTopics", rpc: "discussions.DiscussionApiService/ListTopics", fields: [{ name: "forumSlug", type: "string", optional: false }, { name: "sortBy", type: "enum:TopicListSortBy", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "searchQuery", type: "string", optional: false }, { name: "category", type: "enum:TopicListCategory", optional: false }, { name: "group", type: "enum:TopicListGroup", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "discussions.WriteUpsApiService/GetResolvedWriteUpLinks": { service: "discussions.WriteUpsApiService", method: "GetResolvedWriteUpLinks", rpc: "discussions.WriteUpsApiService/GetResolvedWriteUpLinks", fields: [{ name: "writeUpId", type: "number", optional: false }] },
  "education.EducationApiService/TrackExerciseInteraction": { service: "education.EducationApiService", method: "TrackExerciseInteraction", rpc: "education.EducationApiService/TrackExerciseInteraction", fields: [{ name: "exceptionClass", type: "string", optional: false }, { name: "failureMessage", type: "string", optional: false }, { name: "interactionType", type: "enum:LearnExerciseInteractionType", optional: false }, { name: "learnToolsVersion", type: "string", optional: false }, { name: "forkParentKernelSessionId", type: "number", optional: false }, { name: "outcomeType", type: "enum:LearnExerciseOutcomeType", optional: false }, { name: "questionId", type: "string", optional: false }, { name: "questionType", type: "enum:LearnExerciseQuestionType", optional: false }, { name: "trace", type: "string", optional: false }, { name: "valueTowardsCompletion", type: "object", optional: false }] },
  "kernels.KernelsApiService/CancelKernelSession": { service: "kernels.KernelsApiService", method: "CancelKernelSession", rpc: "kernels.KernelsApiService/CancelKernelSession", fields: [{ name: "kernelSessionId", type: "number", optional: false }] },
  "kernels.KernelsApiService/CreateKernelSession": { service: "kernels.KernelsApiService", method: "CreateKernelSession", rpc: "kernels.KernelsApiService/CreateKernelSession", fields: [{ name: "slug", type: "string", optional: false }, { name: "language", type: "string", optional: false }, { name: "kernelType", type: "string", optional: false }, { name: "dockerImage", type: "string", optional: false }, { name: "machineShape", type: "string", optional: false }, { name: "enableInternet", type: "boolean", optional: false }] },
  "kernels.KernelsApiService/DeleteKernel": { service: "kernels.KernelsApiService", method: "DeleteKernel", rpc: "kernels.KernelsApiService/DeleteKernel", fields: [{ name: "userName", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }] },
  "kernels.KernelsApiService/DownloadKernelOutput": { service: "kernels.KernelsApiService", method: "DownloadKernelOutput", rpc: "kernels.KernelsApiService/DownloadKernelOutput", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "filePath", type: "string", optional: false }, { name: "versionNumber", type: "number", optional: false }] },
  "kernels.KernelsApiService/DownloadKernelOutputZip": { service: "kernels.KernelsApiService", method: "DownloadKernelOutputZip", rpc: "kernels.KernelsApiService/DownloadKernelOutputZip", fields: [{ name: "kernelSessionId", type: "number", optional: false }] },
  "kernels.KernelsApiService/GetAcceleratorQuotaStatistics": { service: "kernels.KernelsApiService", method: "GetAcceleratorQuotaStatistics", rpc: "kernels.KernelsApiService/GetAcceleratorQuotaStatistics", fields: [] },
  "kernels.KernelsApiService/GetKernel": { service: "kernels.KernelsApiService", method: "GetKernel", rpc: "kernels.KernelsApiService/GetKernel", fields: [{ name: "userName", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "versionLabel", type: "string", optional: false }] },
  "kernels.KernelsApiService/GetKernelSessionLogsStream": { service: "kernels.KernelsApiService", method: "GetKernelSessionLogsStream", rpc: "kernels.KernelsApiService/GetKernelSessionLogsStream", fields: [{ name: "kernelSessionId", type: "number", optional: false }, { name: "waitForLogsUrlSeconds", type: "number", optional: false }, { name: "userName", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "versionLabel", type: "string", optional: false }] },
  "kernels.KernelsApiService/GetKernelSessionStatus": { service: "kernels.KernelsApiService", method: "GetKernelSessionStatus", rpc: "kernels.KernelsApiService/GetKernelSessionStatus", fields: [{ name: "userName", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "versionLabel", type: "string", optional: false }] },
  "kernels.KernelsApiService/ListKernelFiles": { service: "kernels.KernelsApiService", method: "ListKernelFiles", rpc: "kernels.KernelsApiService/ListKernelFiles", fields: [{ name: "userName", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "versionLabel", type: "string", optional: false }] },
  "kernels.KernelsApiService/ListKernelSessionOutput": { service: "kernels.KernelsApiService", method: "ListKernelSessionOutput", rpc: "kernels.KernelsApiService/ListKernelSessionOutput", fields: [{ name: "userName", type: "string", optional: false }, { name: "kernelSlug", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "versionLabel", type: "string", optional: false }] },
  "kernels.KernelsApiService/ListKernels": { service: "kernels.KernelsApiService", method: "ListKernels", rpc: "kernels.KernelsApiService/ListKernels", fields: [{ name: "competition", type: "string", optional: false }, { name: "dataset", type: "string", optional: false }, { name: "parentKernel", type: "string", optional: false }, { name: "group", type: "enum:KernelsListViewType", optional: false }, { name: "kernelType", type: "string", optional: false }, { name: "language", type: "string", optional: false }, { name: "outputType", type: "string", optional: false }, { name: "search", type: "string", optional: false }, { name: "sortBy", type: "enum:KernelsListSortType", optional: false }, { name: "user", type: "string", optional: false }, { name: "page", type: "number", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "kernels.KernelsApiService/SaveKernel": { service: "kernels.KernelsApiService", method: "SaveKernel", rpc: "kernels.KernelsApiService/SaveKernel", fields: [{ name: "id", type: "number", optional: false }, { name: "slug", type: "string", optional: false }, { name: "newTitle", type: "string", optional: false }, { name: "text", type: "string", optional: false }, { name: "language", type: "string", optional: false }, { name: "kernelType", type: "string", optional: false }, { name: "datasetDataSources", type: "string", optional: false }, { name: "kernelDataSources", type: "string", optional: false }, { name: "competitionDataSources", type: "string", optional: false }, { name: "categoryIds", type: "string", optional: false }, { name: "isPrivate", type: "boolean", optional: false }, { name: "enableGpu", type: "boolean", optional: false }, { name: "enableInternet", type: "boolean", optional: false }, { name: "dockerImagePinningType", type: "string", optional: false }, { name: "modelDataSources", type: "string", optional: false }, { name: "enableTpu", type: "boolean", optional: false }, { name: "sessionTimeoutSeconds", type: "number", optional: false }, { name: "priority", type: "number", optional: false }, { name: "dockerImage", type: "string", optional: false }, { name: "kernelExecutionType", type: "enum:KernelExecutionType", optional: false }, { name: "machineShape", type: "string", optional: false }] },
  "models.ModelApiService/CreateModel": { service: "models.ModelApiService", method: "CreateModel", rpc: "models.ModelApiService/CreateModel", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "slug", type: "string", optional: false }, { name: "title", type: "string", optional: false }, { name: "subtitle", type: "string", optional: false }, { name: "isPrivate", type: "boolean", optional: false }, { name: "description", type: "string", optional: false }, { name: "publishTime", type: "string", optional: false }, { name: "provenanceSources", type: "string", optional: false }] },
  "models.ModelApiService/CreateModelInstance": { service: "models.ModelApiService", method: "CreateModelInstance", rpc: "models.ModelApiService/CreateModelInstance", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "body", type: "object", optional: false }] },
  "models.ModelApiService/CreateModelInstanceVersion": { service: "models.ModelApiService", method: "CreateModelInstanceVersion", rpc: "models.ModelApiService/CreateModelInstanceVersion", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "instanceSlug", type: "string", optional: false }, { name: "body", type: "object", optional: false }] },
  "models.ModelApiService/CreateModelSigningToken": { service: "models.ModelApiService", method: "CreateModelSigningToken", rpc: "models.ModelApiService/CreateModelSigningToken", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }] },
  "models.ModelApiService/DeleteModel": { service: "models.ModelApiService", method: "DeleteModel", rpc: "models.ModelApiService/DeleteModel", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }] },
  "models.ModelApiService/DeleteModelInstance": { service: "models.ModelApiService", method: "DeleteModelInstance", rpc: "models.ModelApiService/DeleteModelInstance", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "instanceSlug", type: "string", optional: false }] },
  "models.ModelApiService/DeleteModelInstanceVersion": { service: "models.ModelApiService", method: "DeleteModelInstanceVersion", rpc: "models.ModelApiService/DeleteModelInstanceVersion", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "instanceSlug", type: "string", optional: false }, { name: "versionNumber", type: "number", optional: false }] },
  "models.ModelApiService/DownloadModelInstanceVersion": { service: "models.ModelApiService", method: "DownloadModelInstanceVersion", rpc: "models.ModelApiService/DownloadModelInstanceVersion", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "instanceSlug", type: "string", optional: false }, { name: "versionNumber", type: "number", optional: false }, { name: "path", type: "string", optional: false }] },
  "models.ModelApiService/GetModel": { service: "models.ModelApiService", method: "GetModel", rpc: "models.ModelApiService/GetModel", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }] },
  "models.ModelApiService/GetModelInstance": { service: "models.ModelApiService", method: "GetModelInstance", rpc: "models.ModelApiService/GetModelInstance", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "instanceSlug", type: "string", optional: false }] },
  "models.ModelApiService/Keys": { service: "models.ModelApiService", method: "Keys", rpc: "models.ModelApiService/Keys", fields: [] },
  "models.ModelApiService/ListModelGatingUserConsents": { service: "models.ModelApiService", method: "ListModelGatingUserConsents", rpc: "models.ModelApiService/ListModelGatingUserConsents", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "reviewStatus", type: "enum:GatingAgreementRequestsReviewStatus", optional: false }, { name: "isUserRequestDataExpired", type: "boolean", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "models.ModelApiService/ListModelInstanceVersionFiles": { service: "models.ModelApiService", method: "ListModelInstanceVersionFiles", rpc: "models.ModelApiService/ListModelInstanceVersionFiles", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "instanceSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "versionNumber", type: "number", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "models.ModelApiService/ListModelInstanceVersions": { service: "models.ModelApiService", method: "ListModelInstanceVersions", rpc: "models.ModelApiService/ListModelInstanceVersions", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "instanceSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "models.ModelApiService/ListModelInstances": { service: "models.ModelApiService", method: "ListModelInstances", rpc: "models.ModelApiService/ListModelInstances", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }] },
  "models.ModelApiService/ListModels": { service: "models.ModelApiService", method: "ListModels", rpc: "models.ModelApiService/ListModels", fields: [{ name: "search", type: "string", optional: false }, { name: "sortBy", type: "enum:ListModelsOrderBy", optional: false }, { name: "owner", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "onlyVertexModels", type: "boolean", optional: false }] },
  "models.ModelApiService/UpdateModel": { service: "models.ModelApiService", method: "UpdateModel", rpc: "models.ModelApiService/UpdateModel", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "title", type: "string", optional: false }, { name: "subtitle", type: "string", optional: false }, { name: "isPrivate", type: "boolean", optional: false }, { name: "description", type: "string", optional: false }, { name: "publishTime", type: "string", optional: false }, { name: "provenanceSources", type: "string", optional: false }, { name: "updateMask", type: "object", optional: false }] },
  "models.ModelApiService/UpdateModelInstance": { service: "models.ModelApiService", method: "UpdateModelInstance", rpc: "models.ModelApiService/UpdateModelInstance", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "framework", type: "enum:ModelFramework", optional: false }, { name: "instanceSlug", type: "string", optional: false }, { name: "overview", type: "string", optional: false }, { name: "usage", type: "string", optional: false }, { name: "fineTunable", type: "boolean", optional: false }, { name: "trainingData", type: "string", optional: false }, { name: "updateMask", type: "object", optional: false }, { name: "licenseName", type: "string", optional: false }, { name: "modelInstanceType", type: "enum:ModelInstanceType", optional: false }, { name: "baseModelInstance", type: "string", optional: false }, { name: "externalBaseModelUrl", type: "string", optional: false }] },
  "models.ModelApiService/UploadModelFile": { service: "models.ModelApiService", method: "UploadModelFile", rpc: "models.ModelApiService/UploadModelFile", fields: [{ name: "fileName", type: "string", optional: false }, { name: "contentLength", type: "number", optional: false }, { name: "lastModifiedEpochSeconds", type: "number", optional: false }] },
  "models.ModelApiService/WellKnowEndpoint": { service: "models.ModelApiService", method: "WellKnowEndpoint", rpc: "models.ModelApiService/WellKnowEndpoint", fields: [] },
  "models.ModelProxyApiService/CreateDefaultModelProxyToken": { service: "models.ModelProxyApiService", method: "CreateDefaultModelProxyToken", rpc: "models.ModelProxyApiService/CreateDefaultModelProxyToken", fields: [] },
  "models.ModelProxyApiService/GetModelProxyQuotas": { service: "models.ModelProxyApiService", method: "GetModelProxyQuotas", rpc: "models.ModelProxyApiService/GetModelProxyQuotas", fields: [] },
  "models.ModelService/GetModelMetrics": { service: "models.ModelService", method: "GetModelMetrics", rpc: "models.ModelService/GetModelMetrics", fields: [{ name: "ownerSlug", type: "string", optional: false }, { name: "modelSlug", type: "string", optional: false }, { name: "startTime", type: "string", optional: false }] },
  "search.SearchApiService/ListEntities": { service: "search.SearchApiService", method: "ListEntities", rpc: "search.SearchApiService/ListEntities", fields: [{ name: "filters", type: "object", optional: false }, { name: "canonicalOrderBy", type: "enum:ListSearchContentOrderBy", optional: false }, { name: "competitionsOrderBy", type: "enum:SearchCompetitionsOrderBy", optional: false }, { name: "datasetsOrderBy", type: "enum:SearchDatasetsOrderBy", optional: false }, { name: "kernelsOrderBy", type: "enum:SearchKernelsOrderBy", optional: false }, { name: "modelsOrderBy", type: "enum:SearchModelsOrderBy", optional: false }, { name: "discussionsOrderBy", type: "enum:SearchDiscussionsOrderBy", optional: false }, { name: "usersOrderBy", type: "enum:SearchUsersOrderBy", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "pageSize", type: "number", optional: false }, { name: "skip", type: "number", optional: false }] },
  "security.IamService/GetIamPolicy": { service: "security.IamService", method: "GetIamPolicy", rpc: "security.IamService/GetIamPolicy", fields: [{ name: "resourceId", type: "object", optional: false }] },
  "security.IamService/SetIamPolicy": { service: "security.IamService", method: "SetIamPolicy", rpc: "security.IamService/SetIamPolicy", fields: [{ name: "resourceId", type: "object", optional: false }, { name: "policy", type: "object", optional: false }] },
  "security.OAuthService/ExchangeOAuthToken": { service: "security.OAuthService", method: "ExchangeOAuthToken", rpc: "security.OAuthService/ExchangeOAuthToken", fields: [{ name: "code", type: "string", optional: false }, { name: "codeVerifier", type: "string", optional: false }, { name: "grantType", type: "string", optional: false }, { name: "clientId", type: "string", optional: false }, { name: "redirectUri", type: "string", optional: false }, { name: "resource", type: "string", optional: false }, { name: "refreshToken", type: "string", optional: false }] },
  "security.OAuthService/IntrospectToken": { service: "security.OAuthService", method: "IntrospectToken", rpc: "security.OAuthService/IntrospectToken", fields: [{ name: "token", type: "string", optional: false }] },
  "security.OAuthService/RegisterOAuthClient": { service: "security.OAuthService", method: "RegisterOAuthClient", rpc: "security.OAuthService/RegisterOAuthClient", fields: [{ name: "clientName", type: "string", optional: false }, { name: "redirectUris", type: "string", optional: false }, { name: "grantTypes", type: "string", optional: false }, { name: "tokenEndpointAuthMethod", type: "string", optional: false }, { name: "scope", type: "string", optional: false }, { name: "codeChallengeMethod", type: "string", optional: false }] },
  "security.OAuthService/StartOAuthFlow": { service: "security.OAuthService", method: "StartOAuthFlow", rpc: "security.OAuthService/StartOAuthFlow", fields: [{ name: "clientId", type: "string", optional: false }, { name: "redirectUri", type: "string", optional: false }, { name: "scope", type: "string", optional: false }, { name: "state", type: "string", optional: false }, { name: "codeChallenge", type: "string", optional: false }, { name: "codeChallengeMethod", type: "string", optional: false }, { name: "responseType", type: "string", optional: false }, { name: "responseMode", type: "string", optional: false }, { name: "resource", type: "string", optional: false }] },
  "users.AccountService/GenerateAccessToken": { service: "users.AccountService", method: "GenerateAccessToken", rpc: "users.AccountService/GenerateAccessToken", fields: [{ name: "refreshToken", type: "string", optional: false }, { name: "apiVersion", type: "enum:ApiVersion", optional: false }, { name: "expirationDuration", type: "string", optional: false }, { name: "authorizationContext", type: "object", optional: false }, { name: "authorizationScopes", type: "object", optional: false }] },
  "users.GroupApiService/ListSynchronizedGroupMemberships": { service: "users.GroupApiService", method: "ListSynchronizedGroupMemberships", rpc: "users.GroupApiService/ListSynchronizedGroupMemberships", fields: [{ name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "skip", type: "number", optional: false }, { name: "groupSlug", type: "string", optional: false }] },
  "users.GroupApiService/ListUserManagedGroupMemberships": { service: "users.GroupApiService", method: "ListUserManagedGroupMemberships", rpc: "users.GroupApiService/ListUserManagedGroupMemberships", fields: [{ name: "pageSize", type: "number", optional: false }, { name: "pageToken", type: "string", optional: false }, { name: "skip", type: "number", optional: false }, { name: "groupSlug", type: "string", optional: false }] },
};

export const ENUM_VALUES: Record<string, string[]> = {
"PrivatedModerationStatus": [
"PRIVATED_MODERATION_STATUS_UNSPECIFIED",
"PRIVATED_MODERATION_STATUS_NO_ABUSE",
"PERMANENTLY_PRIVATED"
],
"HarnessType": [
"HARNESS_TYPE_UNSPECIFIED",
"HARNESS_TYPE_HARBOR_CANONICAL",
"HARNESS_TYPE_KERNEL_GAME_ARENA",
"HARNESS_TYPE_KERNEL_COMPS_BENCH"
],
"AgentExamSubmissionStatus": [
"AGENT_EXAM_SUBMISSION_STATUS_UNSPECIFIED",
"AGENT_EXAM_SUBMISSION_STATUS_STARTED",
"AGENT_EXAM_SUBMISSION_STATUS_COMPLETED",
"AGENT_EXAM_SUBMISSION_STATUS_TIMED_OUT"
],
"BenchmarkModelImportanceLevel": [
"BENCHMARK_MODEL_IMPORTANCE_LEVEL_UNSPECIFIED",
"CORE"
],
"BenchmarkTaskRunState": [
"BENCHMARK_TASK_RUN_STATE_UNSPECIFIED",
"BENCHMARK_TASK_RUN_STATE_QUEUED",
"BENCHMARK_TASK_RUN_STATE_RUNNING",
"BENCHMARK_TASK_RUN_STATE_COMPLETED",
"BENCHMARK_TASK_RUN_STATE_ERRORED",
"BENCHMARK_TASK_RUN_STATE_SCORE_PENDING"
],
"BenchmarkTaskVersionCreationState": [
"BENCHMARK_TASK_VERSION_CREATION_STATE_UNSPECIFIED",
"BENCHMARK_TASK_VERSION_CREATION_STATE_QUEUED",
"BENCHMARK_TASK_VERSION_CREATION_STATE_RUNNING",
"BENCHMARK_TASK_VERSION_CREATION_STATE_COMPLETED",
"BENCHMARK_TASK_VERSION_CREATION_STATE_ERRORED",
"BENCHMARK_TASK_VERSION_CREATION_STATE_KERNEL_WITHOUT_RUN",
"BENCHMARK_TASK_VERSION_CREATION_STATE_VALIDATION_FAILED",
"BENCHMARK_TASK_VERSION_CREATION_STATE_NO_MODEL_SPECIFIED"
],
"BenchmarkTaskVersionSource": [
"BENCHMARK_TASK_VERSION_SOURCE_UNSPECIFIED",
"EVAL_SANDBOX",
"WEB",
"CLI"
],
"BenchmarkVersionAgentMappingType": [
"BENCHMARK_VERSION_AGENT_MAPPING_TYPE_UNSPECIFIED",
"BENCHMARK_VERSION_AGENT_MAPPING_TYPE_PRINCIPAL"
],
"Modality": [
"MODALITY_UNSPECIFIED",
"MODALITY_TEXT",
"MODALITY_IMAGE",
"MODALITY_VIDEO",
"MODALITY_AUDIO"
],
"ApiBlobType": [
"API_BLOB_TYPE_UNSPECIFIED",
"DATASET",
"MODEL",
"INBOX",
"COMPETITION_SOLUTION"
],
"ContentState": [
"CONTENT_STATE_UNSPECIFIED",
"PENDING_CLASSIFICATION",
"PUBLISHED",
"TEMPORARILY_QUARANTINED",
"PERMANENTLY_QUARANTINED",
"USER_DELETED",
"SYSTEM_DELETED",
"PENDING_PERMANENT_DELETE",
"PERMANENTLY_DELETED",
"DRAFT",
"UNPUBLISHED"
],
"OrganizationCategory": [
"ORGANIZATION_CATEGORY_UNSPECIFIED",
"STUDY_GROUP",
"COMPANY_OR_NON_PROFIT_OR_GOVERNMENT",
"RESEARCH_LAB"
],
"OrganizationMembershipType": [
"ORGANIZATION_MEMBERSHIP_TYPE_UNSPECIFIED",
"MEMBER",
"OWNER",
"CREATOR"
],
"PubliclyCloneable": [
"PUBLICLY_CLONEABLE_UNSPECIFIED",
"PUBLICLY_CLONEABLE_WITH_PRIVATE_SOLUTION_FILE",
"PUBLICLY_CLONEABLE_WITH_PUBLIC_SOLUTION_FILE",
"PUBLICLY_CLONEABLE_ENABLE_HACKATHON_CLONING"
],
"RewardTypeId": [
"REWARD_TYPE_ID_UNSPECIFIED",
"USD",
"KUDOS",
"AUD",
"EUR",
"JOBS",
"SWAG",
"GBP",
"KNOWLEDGE",
"PRIZES",
"NON_MONETARY"
],
"CompetitionDatabundleType": [
"COMPETITION_DATABUNDLE_TYPE_UNSPECIFIED",
"COMPETITION_DATABUNDLE_TYPE_PUBLIC",
"COMPETITION_DATABUNDLE_TYPE_RERUN"
],
"CompetitionListTab": [
"COMPETITION_LIST_TAB_GENERAL",
"COMPETITION_LIST_TAB_ENTERED",
"COMPETITION_LIST_TAB_COMMUNITY",
"COMPETITION_LIST_TAB_HOSTED",
"COMPETITION_LIST_TAB_UNLAUNCHED",
"COMPETITION_LIST_TAB_UNLAUNCHED_COMMUNITY",
"COMPETITION_LIST_TAB_EVERYTHING"
],
"CompetitionPrivacy": [
"COMPETITION_PRIVACY_UNSPECIFIED",
"PUBLIC",
"LIMITED",
"PRIVATE"
],
"CompetitionSortBy": [
"COMPETITION_SORT_BY_GROUPED",
"COMPETITION_SORT_BY_BEST",
"COMPETITION_SORT_BY_PRIZE",
"COMPETITION_SORT_BY_EARLIEST_DEADLINE",
"COMPETITION_SORT_BY_LATEST_DEADLINE",
"COMPETITION_SORT_BY_NUMBER_OF_TEAMS",
"COMPETITION_SORT_BY_RELEVANCE",
"COMPETITION_SORT_BY_RECENTLY_CREATED"
],
"HackathonTrackPrizeType": [
"HACKATHON_TRACK_PRIZE_TYPE_UNSPECIFIED",
"HACKATHON_TRACK_PRIZE_TYPE_KUDOS",
"HACKATHON_TRACK_PRIZE_TYPE_NON_MONETARY",
"HACKATHON_TRACK_PRIZE_TYPE_MONETARY",
"HACKATHON_TRACK_PRIZE_TYPE_SWAG"
],
"HostSegment": [
"HOST_SEGMENT_UNSPECIFIED",
"HOST_SEGMENT_FEATURED",
"HOST_SEGMENT_GETTING_STARTED",
"HOST_SEGMENT_MASTERS",
"HOST_SEGMENT_PLAYGROUND",
"HOST_SEGMENT_RECRUITMENT",
"HOST_SEGMENT_RESEARCH",
"HOST_SEGMENT_COMMUNITY",
"HOST_SEGMENT_ANALYTICS"
],
"SubmissionGroup": [
"SUBMISSION_GROUP_ALL",
"SUBMISSION_GROUP_SUCCESSFUL",
"SUBMISSION_GROUP_SELECTED"
],
"SubmissionSortBy": [
"SUBMISSION_SORT_BY_DATE",
"SUBMISSION_SORT_BY_NAME",
"SUBMISSION_SORT_BY_PRIVATE_SCORE",
"SUBMISSION_SORT_BY_PUBLIC_SCORE"
],
"EpisodeAgentState": [
"EPISODE_AGENT_STATE_UNSPECIFIED",
"EPISODE_AGENT_STATE_PENDING",
"EPISODE_AGENT_STATE_COMPLETE",
"EPISODE_AGENT_STATE_ERROR_EVALUATION",
"EPISODE_AGENT_STATE_ERROR_INVALID_ACTION",
"EPISODE_AGENT_STATE_ERROR_TIMEOUT",
"EPISODE_AGENT_STATE_ERROR_ON_EPISODE"
],
"EpisodeState": [
"EPISODE_STATE_UNSPECIFIED",
"CREATED",
"COMPLETED",
"ERRORED",
"NEVER_STARTED"
],
"EpisodeType": [
"EPISODE_TYPE_UNSPECIFIED",
"EPISODE_TYPE_PUBLIC",
"EPISODE_TYPE_PRIVATE",
"EPISODE_TYPE_EXHIBITION",
"EPISODE_TYPE_VALIDATION"
],
"SearchCompetitionsOrderBy": [
"SEARCH_COMPETITIONS_ORDER_BY_UNSPECIFIED",
"SEARCH_COMPETITIONS_ORDER_BY_DEADLINE",
"SEARCH_COMPETITIONS_ORDER_BY_PRIZE_VALUE",
"SEARCH_COMPETITIONS_ORDER_BY_TEAM_RANK",
"SEARCH_COMPETITIONS_ORDER_BY_LAST_SUBMISSION_DATE"
],
"SearchCompetitionsProfileVisibility": [
"SEARCH_COMPETITIONS_PROFILE_VISIBILITY_ANY",
"SEARCH_COMPETITIONS_PROFILE_VISIBILITY_VISIBLE",
"SEARCH_COMPETITIONS_PROFILE_VISIBILITY_HIDDEN"
],
"SearchCompetitionsRole": [
"SEARCH_COMPETITIONS_ROLE_ANY",
"SEARCH_COMPETITIONS_ROLE_HOST",
"SEARCH_COMPETITIONS_ROLE_PARTICIPANT",
"SEARCH_COMPETITIONS_ROLE_PARTICIPANT_ONLY",
"SEARCH_COMPETITIONS_ROLE_JUDGE"
],
"SearchCompetitionsStatus": [
"SEARCH_COMPETITIONS_STATUS_ANY",
"SEARCH_COMPETITIONS_STATUS_ACTIVE",
"SEARCH_COMPETITIONS_STATUS_COMPLETE",
"SEARCH_COMPETITIONS_STATUS_UNLAUNCHED"
],
"SubmissionStatus": [
"PENDING",
"COMPLETE",
"ERROR"
],
"DatabundleVersionStatus": [
"NOT_YET_PERSISTED",
"BLOBS_RECEIVED",
"BLOBS_DECOMPRESSED",
"BLOBS_COPIED_TO_SDS",
"INDIVIDUAL_BLOBS_COMPRESSED",
"READY",
"FAILED",
"DELETED",
"REPROCESSING"
],
"DatabundleVersionType": [
"DATABUNDLE_VERSION_TYPE_UNSPECIFIED",
"FILESET",
"BIG_QUERY",
"REMOTE_URL_FILE_SET",
"REMOTE_GIT_REPOSITORY_FILE_SET",
"KERNEL_OUTPUT_FILE_SET",
"GCS_FILE_SET",
"API_MODEL",
"REMOTE_HUGGING_FACE_REPOSITORY_FILE_SET"
],
"DatasetFileType": [
"DATASET_FILE_TYPE_UNSPECIFIED",
"DATASET_FILE_TYPE_CSV",
"DATASET_FILE_TYPE_JSON",
"DATASET_FILE_TYPE_SQLITE",
"DATASET_FILE_TYPE_OTHER"
],
"DatasetFileTypeGroup": [
"DATASET_FILE_TYPE_GROUP_ALL",
"DATASET_FILE_TYPE_GROUP_CSV",
"DATASET_FILE_TYPE_GROUP_SQLITE",
"DATASET_FILE_TYPE_GROUP_JSON",
"DATASET_FILE_TYPE_GROUP_BIG_QUERY",
"DATASET_FILE_TYPE_GROUP_PARQUET"
],
"DatasetLicenseGroup": [
"DATASET_LICENSE_GROUP_ALL",
"DATASET_LICENSE_GROUP_CC",
"DATASET_LICENSE_GROUP_GPL",
"DATASET_LICENSE_GROUP_ODB",
"DATASET_LICENSE_GROUP_OTHER"
],
"DatasetSelectionGroup": [
"DATASET_SELECTION_GROUP_PUBLIC",
"DATASET_SELECTION_GROUP_MY",
"DATASET_SELECTION_GROUP_USER",
"DATASET_SELECTION_GROUP_USER_SHARED_WITH_ME",
"DATASET_SELECTION_GROUP_UPVOTED",
"DATASET_SELECTION_GROUP_MY_PRIVATE",
"DATASET_SELECTION_GROUP_MY_PUBLIC",
"DATASET_SELECTION_GROUP_ORGANIZATION",
"DATASET_SELECTION_GROUP_BOOKMARKED",
"DATASET_SELECTION_GROUP_COLLABORATION",
"DATASET_SELECTION_GROUP_SHARED_WITH_USER",
"DATASET_SELECTION_GROUP_FEATURED",
"DATASET_SELECTION_GROUP_ALL",
"DATASET_SELECTION_GROUP_UNFEATURED"
],
"DatasetSizeGroup": [
"DATASET_SIZE_GROUP_ALL",
"DATASET_SIZE_GROUP_SMALL",
"DATASET_SIZE_GROUP_MEDIUM",
"DATASET_SIZE_GROUP_LARGE"
],
"DatasetSortBy": [
"DATASET_SORT_BY_HOTTEST",
"DATASET_SORT_BY_VOTES",
"DATASET_SORT_BY_UPDATED",
"DATASET_SORT_BY_ACTIVE",
"DATASET_SORT_BY_PUBLISHED",
"DATASET_SORT_BY_RELEVANCE",
"DATASET_SORT_BY_LAST_VIEWED",
"DATASET_SORT_BY_USABILITY",
"DATASET_SORT_BY_DOWNLOAD_COUNT",
"DATASET_SORT_BY_NOTEBOOK_COUNT"
],
"DatasetViewedGroup": [
"DATASET_VIEWED_GROUP_UNSPECIFIED",
"DATASET_VIEWED_GROUP_VIEWED"
],
"SearchDatasetsOrderBy": [
"SEARCH_DATASETS_ORDER_BY_UNSPECIFIED",
"SEARCH_DATASETS_ORDER_BY_USABILITY_RATING"
],
"CommentAuthorType": [
"COMMENT_AUTHOR_TYPE_UNSPECIFIED",
"HOST",
"DATASET_CREATOR",
"TOPIC",
"COMMENT",
"ADMIN",
"MODEL_CREATOR",
"JUDGE"
],
"CommentListSortBy": [
"COMMENT_LIST_SORT_BY_UNSPECIFIED",
"COMMENT_LIST_SORT_BY_HOT",
"COMMENT_LIST_SORT_BY_NEW",
"COMMENT_LIST_SORT_BY_OLD",
"COMMENT_LIST_SORT_BY_TOP"
],
"EmojiReaction": [
"EMOJI_REACTION_UNSPECIFIED",
"THANK_YOU",
"YAY",
"LOVE",
"KAGGLE",
"FUNNY",
"SURPRISE"
],
"FollowUpStatus": [
"NONE",
"IN_PROGRESS",
"DONE"
],
"TopicListCategory": [
"TOPIC_LIST_CATEGORY_UNSPECIFIED",
"TOPIC_LIST_CATEGORY_ALL",
"TOPIC_LIST_CATEGORY_FORUMS",
"TOPIC_LIST_CATEGORY_COMPETITIONS",
"TOPIC_LIST_CATEGORY_DATASETS",
"TOPIC_LIST_CATEGORY_COMPETITION_WRITE_UPS",
"TOPIC_LIST_CATEGORY_MODELS",
"TOPIC_LIST_CATEGORY_BENCHMARKS"
],
"TopicListGroup": [
"TOPIC_LIST_GROUP_UNSPECIFIED",
"TOPIC_LIST_GROUP_ALL",
"TOPIC_LIST_GROUP_OWNED",
"TOPIC_LIST_GROUP_UPVOTED",
"TOPIC_LIST_GROUP_BOOKMARKED",
"TOPIC_LIST_GROUP_MY_ACTIVITY",
"TOPIC_LIST_GROUP_DRAFTS"
],
"TopicListSortBy": [
"TOPIC_LIST_SORT_BY_UNSPECIFIED",
"TOPIC_LIST_SORT_BY_HOT",
"TOPIC_LIST_SORT_BY_TOP",
"TOPIC_LIST_SORT_BY_NEW",
"TOPIC_LIST_SORT_BY_RECENT",
"TOPIC_LIST_SORT_BY_ACTIVE",
"TOPIC_LIST_SORT_BY_RELEVANCE"
],
"SearchDiscussionsDocumentType": [
"SEARCH_DISCUSSIONS_DOCUMENT_TYPE_UNSPECIFIED",
"SEARCH_DISCUSSIONS_DOCUMENT_TYPE_COMMENT",
"SEARCH_DISCUSSIONS_DOCUMENT_TYPE_TOPIC",
"SEARCH_DISCUSSIONS_DOCUMENT_TYPE_WRITE_UP"
],
"SearchDiscussionsOrderBy": [
"SEARCH_DISCUSSIONS_ORDER_BY_UNSPECIFIED",
"SEARCH_DISCUSSIONS_ORDER_BY_LAST_TOPIC_COMMENT_DATE"
],
"SearchDiscussionsSourceType": [
"SEARCH_DISCUSSIONS_SOURCE_TYPE_UNSPECIFIED",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_COMPETITION",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_DATASET",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_KERNEL",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_SITE_FORUM",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_COMPETITION_SOLUTION",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_MODEL",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_WRITE_UP",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_LEARN_TRACK",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_BENCHMARK",
"SEARCH_DISCUSSIONS_SOURCE_TYPE_BENCHMARK_TASK"
],
"SearchDiscussionsTopicType": [
"SEARCH_DISCUSSIONS_TOPIC_TYPE_UNSPECIFIED",
"SEARCH_DISCUSSIONS_TOPIC_TYPE_TOPICS",
"SEARCH_DISCUSSIONS_TOPIC_TYPE_WRITE_UPS"
],
"WriteUpInclusionType": [
"WRITE_UP_INCLUSION_TYPE_UNSPECIFIED",
"WRITE_UP_INCLUSION_TYPE_EXCLUDE",
"WRITE_UP_INCLUSION_TYPE_INCLUDE",
"WRITE_UP_INCLUSION_TYPE_ONLY"
],
"ResolvedWriteUpLinkType": [
"RESOLVED_WRITE_UP_LINK_TYPE_UNSPECIFIED",
"RESOLVED_WRITE_UP_LINK_TYPE_DATASET",
"RESOLVED_WRITE_UP_LINK_TYPE_NOTEBOOK",
"RESOLVED_WRITE_UP_LINK_TYPE_MODEL",
"RESOLVED_WRITE_UP_LINK_TYPE_BENCHMARK",
"RESOLVED_WRITE_UP_LINK_TYPE_YOUTUBE",
"RESOLVED_WRITE_UP_LINK_TYPE_EXTERNAL",
"RESOLVED_WRITE_UP_LINK_TYPE_IMAGE"
],
"WriteUpLinkLocation": [
"WRITE_UP_LINK_LOCATION_UNSPECIFIED",
"ADDITIONAL_LINKS",
"CAROUSEL"
],
"WriteUpLinkMediaType": [
"WRITE_UP_LINK_MEDIA_TYPE_UNSPECIFIED",
"IMAGE",
"VIDEO"
],
"WriteUpType": [
"WRITE_UP_TYPE_UNSPECIFIED",
"HACKATHON_PROJECT",
"COMPETITION_SOLUTION",
"PERSONAL_PROJECT",
"KNOWLEDGE",
"FORUM_TOPIC",
"BLOG"
],
"LearnExerciseInteractionType": [
"LEARN_EXERCISE_INTERACTION_TYPE_UNSPECIFIED",
"CHECK",
"HINT",
"SOLUTION"
],
"LearnExerciseOutcomeType": [
"LEARN_EXERCISE_OUTCOME_TYPE_UNSPECIFIED",
"PASS",
"FAIL",
"EXCEPTION",
"UNATTEMPTED"
],
"LearnExerciseQuestionType": [
"LEARN_EXERCISE_QUESTION_TYPE_UNSPECIFIED",
"EQUALITY_CHECK_PROBLEM",
"CODING_PROBLEM",
"FUNCTION_PROBLEM",
"THOUGHT_EXPERIMENT"
],
"LearnNudgeType": [
"COURSE_COMPLETE_NO_BONUS_LESSONS",
"COURSE_COMPLETE_WITH_BONUS_LESSONS",
"COURSE_INCOMPLETE",
"DO_EXERCISE",
"DO_TUTORIAL"
],
"KernelExecutionType": [
"KERNEL_EXECUTION_TYPE_UNSPECIFIED",
"SAVE_AND_RUN_ALL",
"INTER_ACTIVE",
"QUICK_SAVE"
],
"KernelWorkerStatus": [
"QUEUED",
"RUNNING",
"COMPLETE",
"ERROR",
"CANCEL_REQUESTED",
"CANCEL_ACKNOWLEDGED",
"NEW_SCRIPT"
],
"KernelsListSortType": [
"HOTNESS",
"COMMENT_COUNT",
"DATE_CREATED",
"DATE_RUN",
"RELEVANCE",
"SCORE_ASCENDING",
"SCORE_DESCENDING",
"VIEW_COUNT",
"VOTE_COUNT"
],
"KernelsListViewType": [
"KERNELS_LIST_VIEW_TYPE_UNSPECIFIED",
"PROFILE",
"UPVOTED",
"EVERYONE",
"COLLABORATION",
"FORK",
"BOOKMARKED",
"RECENTLY_VIEWED",
"PUBLIC_AND_USERS_PRIVATE"
],
"SearchKernelsOrderBy": [
"SEARCH_KERNELS_ORDER_BY_UNSPECIFIED",
"SEARCH_KERNELS_ORDER_BY_TOTAL_COMMENTS"
],
"UserLicenseAgreementStatus": [
"USER_LICENSE_AGREEMENT_STATUS_UNSPECIFIED",
"USER_LICENSE_AGREEMENT_STATUS_PENDING",
"USER_LICENSE_AGREEMENT_STATUS_ACCEPTED",
"USER_LICENSE_AGREEMENT_STATUS_REJECTED",
"USER_LICENSE_AGREEMENT_STATUS_EXPIRED"
],
"GatingAgreementRequestsExpiryStatus": [
"GATING_AGREEMENT_REQUESTS_EXPIRY_STATUS_UNSPECIFIED",
"GATING_AGREEMENT_REQUESTS_EXPIRY_STATUS_NOT_EXPIRED",
"GATING_AGREEMENT_REQUESTS_EXPIRY_STATUS_IS_EXPIRED"
],
"GatingAgreementRequestsReviewStatus": [
"GATING_AGREEMENT_REQUESTS_REVIEW_STATUS_UNSPECIFIED",
"GATING_AGREEMENT_REQUESTS_REVIEW_STATUS_PENDING",
"GATING_AGREEMENT_REQUESTS_REVIEW_STATUS_ACCEPTED",
"GATING_AGREEMENT_REQUESTS_REVIEW_STATUS_REJECTED"
],
"ListModelsOrderBy": [
"LIST_MODELS_ORDER_BY_UNSPECIFIED",
"LIST_MODELS_ORDER_BY_HOTNESS",
"LIST_MODELS_ORDER_BY_DOWNLOAD_COUNT",
"LIST_MODELS_ORDER_BY_VOTE_COUNT",
"LIST_MODELS_ORDER_BY_NOTEBOOK_COUNT",
"LIST_MODELS_ORDER_BY_PUBLISH_TIME",
"LIST_MODELS_ORDER_BY_CREATE_TIME",
"LIST_MODELS_ORDER_BY_UPDATE_TIME",
"LIST_MODELS_ORDER_BY_VIEW_TIME_DESC"
],
"ModelFramework": [
"MODEL_FRAMEWORK_UNSPECIFIED",
"MODEL_FRAMEWORK_TENSOR_FLOW_1",
"MODEL_FRAMEWORK_TENSOR_FLOW_2",
"MODEL_FRAMEWORK_TF_LITE",
"MODEL_FRAMEWORK_TF_JS",
"MODEL_FRAMEWORK_PY_TORCH",
"MODEL_FRAMEWORK_JAX",
"MODEL_FRAMEWORK_FLAX",
"MODEL_FRAMEWORK_PAX",
"MODEL_FRAMEWORK_MAX_TEXT",
"MODEL_FRAMEWORK_GEMMA_CPP",
"MODEL_FRAMEWORK_GGML",
"MODEL_FRAMEWORK_GGUF",
"MODEL_FRAMEWORK_CORAL",
"MODEL_FRAMEWORK_SCIKIT_LEARN",
"MODEL_FRAMEWORK_MXNET",
"MODEL_FRAMEWORK_ONNX",
"MODEL_FRAMEWORK_KERAS",
"MODEL_FRAMEWORK_TRANSFORMERS",
"MODEL_FRAMEWORK_API",
"MODEL_FRAMEWORK_OTHER",
"MODEL_FRAMEWORK_TENSOR_RT_LLM",
"MODEL_FRAMEWORK_TRITON",
"MODEL_FRAMEWORK_VLLM"
],
"ModelInstanceType": [
"MODEL_INSTANCE_TYPE_UNSPECIFIED",
"MODEL_INSTANCE_TYPE_BASE_MODEL",
"MODEL_INSTANCE_TYPE_KAGGLE_VARIANT",
"MODEL_INSTANCE_TYPE_EXTERNAL_VARIANT"
],
"ModelProxyQuotaRefillPeriod": [
"REFILL_PERIOD_UNSPECIFIED",
"DAILY",
"MONTHLY"
],
"ModelVersionLinkType": [
"MODEL_VERSION_LINK_TYPE_UNSPECIFIED",
"MODEL_VERSION_LINK_TYPE_VERTEX_OPEN",
"MODEL_VERSION_LINK_TYPE_VERTEX_DEPLOY"
],
"SigstoreState": [
"SIGSTORE_STATE_UNSPECIFIED",
"SIGSTORE_STATE_NONE",
"SIGSTORE_STATE_PENDING",
"SIGSTORE_STATE_SIGNED",
"SIGSTORE_STATE_FAILED"
],
"SearchModelsOrderBy": [
"MODELS_SEARCH_ORDER_BY_UNSPECIFIED",
"MODELS_SEARCH_ORDER_BY_DOWNLOAD_COUNT",
"MODELS_SEARCH_ORDER_BY_NOTEBOOK_COUNT",
"MODELS_SEARCH_ORDER_BY_PUBLISH_DATE"
],
"ApiListType": [
"API_LIST_TYPE_UNSPECIFIED",
"API_LIST_TYPE_YOUR_WORK"
],
"DocumentType": [
"DOCUMENT_TYPE_UNSPECIFIED",
"BLOG",
"COMPETITION",
"DATASET",
"KERNEL",
"COMMENT",
"TOPIC",
"USER",
"COURSE",
"TUTORIAL",
"MODEL",
"RESOURCEREFERENCE",
"BENCHMARKTASK",
"BENCHMARK"
],
"ListSearchContentOrderBy": [
"LIST_SEARCH_CONTENT_ORDER_BY_UNSPECIFIED",
"LIST_SEARCH_CONTENT_ORDER_BY_DATE_CREATED",
"LIST_SEARCH_CONTENT_ORDER_BY_DATE_UPDATED",
"LIST_SEARCH_CONTENT_ORDER_BY_HOTNESS",
"LIST_SEARCH_CONTENT_ORDER_BY_LAST_VIEWED",
"LIST_SEARCH_CONTENT_ORDER_BY_TOTAL_COMMENTS",
"LIST_SEARCH_CONTENT_ORDER_BY_VOTES"
],
"OwnerType": [
"OWNER_TYPE_UNSPECIFIED",
"OWNER_TYPE_OWNS",
"OWNER_TYPE_COLLABORATIONS",
"OWNER_TYPE_SHARED_WITH_CURRENT_USER"
],
"PrivacyFilter": [
"ALL",
"PRIVATE",
"PUBLIC"
],
"CanonicalRole": [
"CANONICAL_ROLE_UNSPECIFIED",
"CANONICAL_ROLE_VIEWER",
"CANONICAL_ROLE_EDITOR",
"CANONICAL_ROLE_ADMIN"
],
"KaggleResourceType": [
"KAGGLE_RESOURCE_TYPE_UNSPECIFIED",
"KAGGLE_RESOURCE_TYPE_WILDCARD_ALL",
"KAGGLE_RESOURCE_TYPE_USERS",
"KAGGLE_RESOURCE_TYPE_USER_ATTRIBUTES",
"KAGGLE_RESOURCE_TYPE_ATTRIBUTES",
"KAGGLE_RESOURCE_TYPE_ACCESS_TOKENS",
"KAGGLE_RESOURCE_TYPE_API_TOKENS",
"KAGGLE_RESOURCE_TYPE_SYNCHRONIZED_GROUPS",
"KAGGLE_RESOURCE_TYPE_BLOBS",
"KAGGLE_RESOURCE_TYPE_LICENSES",
"KAGGLE_RESOURCE_TYPE_LICENSE_USER_AGREEMENTS",
"KAGGLE_RESOURCE_TYPE_SEARCH_PROXY",
"KAGGLE_RESOURCE_TYPE_SECRETS",
"KAGGLE_RESOURCE_TYPE_SECRET_ATTACHMENTS",
"KAGGLE_RESOURCE_TYPE_TAGS",
"KAGGLE_RESOURCE_TYPE_RESOURCES",
"KAGGLE_RESOURCE_TYPE_USER_MANAGED_GROUPS",
"KAGGLE_RESOURCE_TYPE_USER_MANAGED_GROUP_INVITES",
"KAGGLE_RESOURCE_TYPE_USER_MANAGED_GROUP_MEMBERSHIPS",
"KAGGLE_RESOURCE_TYPE_OAUTH_CLIENTS",
"KAGGLE_RESOURCE_TYPE_RESOURCE_ACCESS_GROUPS",
"KAGGLE_RESOURCE_TYPE_OPERATIONS",
"KAGGLE_RESOURCE_TYPE_AGENT_EXAMS",
"KAGGLE_RESOURCE_TYPE_FORUMS",
"KAGGLE_RESOURCE_TYPE_FORUM_TOPICS",
"KAGGLE_RESOURCE_TYPE_FORUM_MESSAGES",
"KAGGLE_RESOURCE_TYPE_FORUM_MESSAGE_ATTACHMENTS",
"KAGGLE_RESOURCE_TYPE_BADGES",
"KAGGLE_RESOURCE_TYPE_USER_BADGES",
"KAGGLE_RESOURCE_TYPE_BOOKMARKS",
"KAGGLE_RESOURCE_TYPE_COLLECTIONS",
"KAGGLE_RESOURCE_TYPE_NUDGES",
"KAGGLE_RESOURCE_TYPE_ORGANIZATIONS",
"KAGGLE_RESOURCE_TYPE_ORGANIZATION_MEMBERS",
"KAGGLE_RESOURCE_TYPE_SUGGESTED_ITEMS",
"KAGGLE_RESOURCE_TYPE_WRITE_UPS",
"KAGGLE_RESOURCE_TYPE_VOTES",
"KAGGLE_RESOURCE_TYPE_OPEN_GRAPH_IMAGE_METADATUM",
"KAGGLE_RESOURCE_TYPE_COMPETITIONS",
"KAGGLE_RESOURCE_TYPE_COMPETITION_LEADERBOARDS",
"KAGGLE_RESOURCE_TYPE_EPISODES",
"KAGGLE_RESOURCE_TYPE_EPISODE_AGENTS",
"KAGGLE_RESOURCE_TYPE_EVALUATION_ALGORITHMS",
"KAGGLE_RESOURCE_TYPE_HOST_SEGMENTS",
"KAGGLE_RESOURCE_TYPE_PAGES",
"KAGGLE_RESOURCE_TYPE_SUBMISSIONS",
"KAGGLE_RESOURCE_TYPE_SUBMISSION_RESCORES",
"KAGGLE_RESOURCE_TYPE_TEAMS",
"KAGGLE_RESOURCE_TYPE_TEAM_MERGE_REQUESTS",
"KAGGLE_RESOURCE_TYPE_HACKATHON_WRITE_UPS",
"KAGGLE_RESOURCE_TYPE_COMPETITION_METRIC_VERSIONS",
"KAGGLE_RESOURCE_TYPE_HACKATHONS",
"KAGGLE_RESOURCE_TYPE_DATASETS",
"KAGGLE_RESOURCE_TYPE_DATASET_VERSIONS",
"KAGGLE_RESOURCE_TYPE_DATASET_SUGGESTION_BUNDLES",
"KAGGLE_RESOURCE_TYPE_DATABUNDLES",
"KAGGLE_RESOURCE_TYPE_DATABUNDLE_VERSIONS",
"KAGGLE_RESOURCE_TYPE_DATA_VIEWS",
"KAGGLE_RESOURCE_TYPE_KERNELS",
"KAGGLE_RESOURCE_TYPE_KERNEL_SESSIONS",
"KAGGLE_RESOURCE_TYPE_KERNEL_SNIPPETS",
"KAGGLE_RESOURCE_TYPE_KERNEL_SOURCE_REFERENCES",
"KAGGLE_RESOURCE_TYPE_KERNEL_VERSIONS",
"KAGGLE_RESOURCE_TYPE_RESOURCE_REFERENCES",
"KAGGLE_RESOURCE_TYPE_MODELS",
"KAGGLE_RESOURCE_TYPE_MODEL_INSTANCES",
"KAGGLE_RESOURCE_TYPE_MODEL_INSTANCE_VERSIONS",
"KAGGLE_RESOURCE_TYPE_MODEL_VERSIONS",
"KAGGLE_RESOURCE_TYPE_GATING_AGREEMENTS",
"KAGGLE_RESOURCE_TYPE_GATING_AGREEMENTS_USER_CONSENTS",
"KAGGLE_RESOURCE_TYPE_MODEL_PROXY",
"KAGGLE_RESOURCE_TYPE_BENCHMARKS",
"KAGGLE_RESOURCE_TYPE_BENCHMARK_VERSIONS",
"KAGGLE_RESOURCE_TYPE_BENCHMARK_MODELS",
"KAGGLE_RESOURCE_TYPE_BENCHMARK_MODEL_VERSIONS",
"KAGGLE_RESOURCE_TYPE_BENCHMARK_TASKS",
"KAGGLE_RESOURCE_TYPE_BENCHMARK_TASK_VERSIONS",
"KAGGLE_RESOURCE_TYPE_BENCHMARK_TASK_RUNS",
"KAGGLE_RESOURCE_TYPE_KKB_SESSIONS",
"KAGGLE_RESOURCE_TYPE_BENCHMARK_MODEL_VERSION_CONFIGS",
"KAGGLE_RESOURCE_TYPE_HARNESSES",
"KAGGLE_RESOURCE_TYPE_HARNESS_VERSIONS",
"KAGGLE_RESOURCE_TYPE_AGENTS",
"KAGGLE_RESOURCE_TYPE_COURSE_TRACKS",
"KAGGLE_RESOURCE_TYPE_COURSE_LESSONS",
"KAGGLE_RESOURCE_TYPE_COURSE_TUTORIALS"
],
"ApiVersion": [
"API_VERSION_UNSPECIFIED",
"API_VERSION_V1",
"API_VERSION_V2"
],
"GroupMembershipRole": [
"GROUP_MEMBERSHIP_ROLE_UNSPECIFIED",
"GROUP_MEMBERSHIP_ROLE_ADMIN",
"GROUP_MEMBERSHIP_ROLE_OWNER",
"GROUP_MEMBERSHIP_ROLE_MEMBER"
],
"Medal": [
"MEDAL_UNSPECIFIED",
"GOLD",
"SILVER",
"BRONZE"
],
"UserAchievementType": [
"USER_ACHIEVEMENT_TYPE_UNSPECIFIED",
"USER_ACHIEVEMENT_TYPE_COMPETITIONS",
"USER_ACHIEVEMENT_TYPE_NOTEBOOKS",
"USER_ACHIEVEMENT_TYPE_DISCUSSION",
"USER_ACHIEVEMENT_TYPE_DATASETS"
],
"SearchUsersOrderBy": [
"SEARCH_USERS_ORDER_BY_UNSPECIFIED",
"SEARCH_USERS_ORDER_BY_COMPETITION_RANKING",
"SEARCH_USERS_ORDER_BY_KERNEL_RANKING",
"SEARCH_USERS_ORDER_BY_DATASET_RANKING",
"SEARCH_USERS_ORDER_BY_DISPLAY_NAME",
"SEARCH_USERS_ORDER_BY_TIER_AND_LEVEL",
"SEARCH_USERS_ORDER_BY_OLDEST_JOIN_DATE",
"SEARCH_USERS_ORDER_BY_NEWEST_JOIN_DATE"
],
"CollaboratorType": [
"COLLABORATOR_TYPE_UNSPECIFIED",
"READER",
"WRITER",
"OWNER",
"ADMIN"
],
"UserAchievementTier": [
"NOVICE",
"CONTRIBUTOR",
"EXPERT",
"MASTER",
"GRANDMASTER",
"STAFF",
"ORGANIZATION",
"RECALC"
]
};
