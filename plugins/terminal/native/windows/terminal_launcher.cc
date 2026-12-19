// First-party terminal launcher (Windows x64, Node-API v8).
// Creation-time Job binding with retained original process/thread HANDLEs,
// explicit resume, bounded command line and allowlisted environment block.
// Raw HANDLE values never cross into JavaScript; no PID-based reopen/terminate.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <node_api.h>
#include <windows.h>
#include <algorithm>
#include <cstdint>
#include <cwchar>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#ifndef PROC_THREAD_ATTRIBUTE_JOB_LIST
#define PROC_THREAD_ATTRIBUTE_JOB_LIST 0x0002000D
#endif

namespace {
constexpr size_t kMaxCommandLineChars = 32767; // including terminating NUL
constexpr size_t kMaxEnvironmentChars = 32767; // including separators and final NUL
constexpr uint32_t kMaxExitWaitMs = 60000;

void ThrowError(napi_env env, const std::string& message) {
    napi_throw_error(env, "EINVAL", message.c_str());
}

std::wstring ToWide(const std::string& value, const char* what) {
    if (value.empty()) return std::wstring();
    int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), nullptr, 0);
    if (count <= 0) throw std::runtime_error(std::string(what) + " is not valid UTF-8");
    std::wstring result(static_cast<size_t>(count), L'\0');
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), result.data(), count) != count)
        throw std::runtime_error(std::string(what) + " cannot be converted to UTF-16");
    return result;
}

std::string GetUtf8(napi_env env, napi_value value, const char* what) {
    napi_valuetype type;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_string)
        throw std::runtime_error(std::string(what) + " must be a string");
    size_t length = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length > 262144)
        throw std::runtime_error(std::string(what) + " is too long");
    std::string result(length + 1, '\0');
    size_t written = 0;
    if (napi_get_value_string_utf8(env, value, result.data(), result.size(), &written) != napi_ok || written != length)
        throw std::runtime_error(std::string(what) + " cannot be read");
    result.resize(length);
    return result;
}

bool HasOwn(napi_env env, napi_value object, const char* key) {
    bool has = false;
    if (napi_has_named_property(env, object, key, &has) != napi_ok)
        throw std::runtime_error(std::string("cannot inspect option: ") + key);
    return has;
}

napi_value GetOwn(napi_env env, napi_value object, const char* key) {
    napi_value value;
    if (napi_get_named_property(env, object, key, &value) != napi_ok)
        throw std::runtime_error(std::string("cannot read option: ") + key);
    return value;
}

std::vector<std::string> OwnKeys(napi_env env, napi_value object, const char* what) {
    napi_value names;
    if (napi_get_property_names(env, object, &names) != napi_ok)
        throw std::runtime_error(std::string("cannot enumerate ") + what);
    uint32_t count = 0;
    if (napi_get_array_length(env, names, &count) != napi_ok)
        throw std::runtime_error(std::string("cannot count ") + what);
    std::vector<std::string> keys;
    keys.reserve(count);
    for (uint32_t i = 0; i < count; i++) {
        napi_value item;
        if (napi_get_element(env, names, i, &item) != napi_ok)
            throw std::runtime_error(std::string("cannot read ") + what);
        keys.push_back(GetUtf8(env, item, what));
    }
    return keys;
}

bool IsAbsoluteDrivePath(const std::wstring& path) {
    return path.size() >= 3 && ((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) &&
        path[1] == L':' && (path[2] == L'\\' || path[2] == L'/') &&
        path.find(L'"') == std::wstring::npos && path.find(L'\0') == std::wstring::npos;
}

std::wstring Quote(const std::wstring& value, const char* what) {
    if (value.find(L'"') != std::wstring::npos || value.find(L'\0') != std::wstring::npos)
        throw std::runtime_error(std::string(what) + " must not contain a quote or NUL");
    return L"\"" + value + L"\"";
}

std::wstring BuildCommandLine(const std::wstring& application, const std::vector<std::wstring>& args) {
    std::wstring command = Quote(application, "application");
    for (const auto& arg : args) {
        command.push_back(L' ');
        command += Quote(arg, "argument");
    }
    if (command.size() + 1 > kMaxCommandLineChars)
        throw std::runtime_error("command line exceeds 32767 UTF-16 characters including NUL");
    return command;
}

const wchar_t* const kAllowedEnvironmentKeys[] = {
    L"SystemRoot", L"WINDIR", L"PATH", L"TEMP", L"TMP", L"PATHEXT", L"ComSpec", L"SystemDrive",
    L"USERPROFILE", L"HOMEDRIVE", L"HOMEPATH", L"LOCALAPPDATA", L"APPDATA", L"PSModulePath",
    L"ProgramFiles", L"ProgramFiles(x86)", L"ProgramW6432", L"PUBLIC", L"USERDOMAIN", L"LOGONSERVER",
    L"SESSIONNAME", L"PROCESSOR_ARCHITECTURE", L"PROCESSOR_IDENTIFIER", L"NUMBER_OF_PROCESSORS",
    L"WEAVESPACE_TERMINAL_CHANNEL"
};

bool IsAllowedEnvironmentKey(const std::wstring& key) {
    for (const wchar_t* allowed : kAllowedEnvironmentKeys) {
        if (_wcsicmp(key.c_str(), allowed) == 0) return true;
    }
    return false;
}

std::vector<wchar_t> BuildEnvironmentBlock(const std::vector<std::pair<std::wstring, std::wstring>>& entries) {
    std::vector<std::pair<std::wstring, std::wstring>> sorted = entries;
    std::sort(sorted.begin(), sorted.end(), [](const auto& a, const auto& b) {
        return _wcsicmp(a.first.c_str(), b.first.c_str()) < 0;
    });
    for (size_t i = 1; i < sorted.size(); i++) {
        if (_wcsicmp(sorted[i - 1].first.c_str(), sorted[i].first.c_str()) == 0)
            throw std::runtime_error("environment contains duplicate keys");
    }
    std::vector<wchar_t> block;
    for (const auto& entry : sorted) {
        block.insert(block.end(), entry.first.begin(), entry.first.end());
        block.push_back(L'=');
        block.insert(block.end(), entry.second.begin(), entry.second.end());
        block.push_back(L'\0');
    }
    block.push_back(L'\0');
    if (block.size() == 1) block.push_back(L'\0');
    if (block.size() > kMaxEnvironmentChars)
        throw std::runtime_error("environment block exceeds 32767 UTF-16 characters");
    return block;
}

struct JobState {
    HANDLE handle = nullptr;
    bool closed = false;
};

struct ProcessState {
    HANDLE process = nullptr;
    HANDLE thread = nullptr;
    bool resumed = false;
    bool closed = false;
};

void JobFinalize(napi_env, void* data, void*) {
    auto* state = static_cast<JobState*>(data);
    if (state->handle) CloseHandle(state->handle);
    delete state;
}

void ProcessFinalize(napi_env, void* data, void*) {
    auto* state = static_cast<ProcessState*>(data);
    if (state->process) CloseHandle(state->process);
    if (state->thread) CloseHandle(state->thread);
    delete state;
}

template <typename T>
T* UnwrapThis(napi_env env, napi_callback_info info, size_t* argcOut = nullptr, napi_value* argvOut = nullptr, size_t maxArgc = 0) {
    size_t argc = maxArgc;
    napi_value self;
    napi_value localArgv[4];
    napi_value* target = argvOut ? argvOut : localArgv;
    if (napi_get_cb_info(env, info, &argc, target, &self, nullptr) != napi_ok)
        throw std::runtime_error("cannot read callback arguments");
    if (argcOut) *argcOut = argc;
    void* data = nullptr;
    if (napi_unwrap(env, self, &data) != napi_ok || !data)
        throw std::runtime_error("invalid native lease receiver");
    return static_cast<T*>(data);
}

void SetMethod(napi_env env, napi_value object, const char* name, napi_callback callback) {
    napi_value fn;
    if (napi_create_function(env, name, NAPI_AUTO_LENGTH, callback, nullptr, &fn) != napi_ok)
        throw std::runtime_error("cannot create native method");
    if (napi_set_named_property(env, object, name, fn) != napi_ok)
        throw std::runtime_error("cannot attach native method");
}

napi_value MakeBoolean(napi_env env, bool value) {
    napi_value result;
    napi_get_boolean(env, value, &result);
    return result;
}

napi_value JobClose(napi_env env, napi_callback_info info);
napi_value JobActiveCount(napi_env env, napi_callback_info info);
napi_value JobTerminate(napi_env env, napi_callback_info info);
napi_value ProcessInJob(napi_env env, napi_callback_info info);
napi_value ProcessResume(napi_env env, napi_callback_info info);
napi_value ProcessWaitExit(napi_env env, napi_callback_info info);
napi_value ProcessTerminate(napi_env env, napi_callback_info info);
napi_value ProcessClose(napi_env env, napi_callback_info info);

napi_value WrapJob(napi_env env, HANDLE handle) {
    napi_value object;
    if (napi_create_object(env, &object) != napi_ok) throw std::runtime_error("cannot allocate Job lease");
    auto* state = new JobState{handle, false};
    if (napi_wrap(env, object, state, JobFinalize, nullptr, nullptr) != napi_ok) {
        delete state;
        throw std::runtime_error("cannot wrap Job lease");
    }
    SetMethod(env, object, "close", JobClose);
    SetMethod(env, object, "activeCount", JobActiveCount);
    SetMethod(env, object, "terminate", JobTerminate);
    return object;
}

napi_value JobActiveCount(napi_env env, napi_callback_info info) {
    try {
        auto* state = UnwrapThis<JobState>(env, info);
        if (state->closed || !state->handle) throw std::runtime_error("Job lease is closed");
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting{};
        if (!QueryInformationJobObject(state->handle, JobObjectBasicAccountingInformation,
                &accounting, sizeof(accounting), nullptr))
            throw std::runtime_error("QueryInformationJobObject active process count failed");
        napi_value result;
        if (napi_create_uint32(env, accounting.ActiveProcesses, &result) != napi_ok)
            throw std::runtime_error("cannot allocate active process count");
        return result;
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value JobTerminate(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 0;
        napi_value argv[1];
        auto* state = UnwrapThis<JobState>(env, info, &argc, argv, 1);
        if (state->closed || !state->handle) throw std::runtime_error("Job lease is closed");
        uint32_t code = 1;
        if (argc == 1) {
            napi_valuetype type;
            if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_number ||
                napi_get_value_uint32(env, argv[0], &code) != napi_ok)
                throw std::runtime_error("terminate code must be a number");
        }
        if (!TerminateJobObject(state->handle, code))
            throw std::runtime_error("TerminateJobObject failed for retained Job HANDLE");
        return MakeBoolean(env, true);
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value JobClose(napi_env env, napi_callback_info info) {
    try {
        auto* state = UnwrapThis<JobState>(env, info);
        if (!state->closed) {
            state->closed = true;
            if (state->handle) {
                CloseHandle(state->handle);
                state->handle = nullptr;
            }
        }
        napi_value undefined;
        napi_get_undefined(env, &undefined);
        return undefined;
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

std::vector<HANDLE> ReadJobs(napi_env env, napi_value options) {
    std::vector<HANDLE> jobs;
    if (!HasOwn(env, options, "jobs")) return jobs;
    napi_value value = GetOwn(env, options, "jobs");
    napi_valuetype type;
    bool isArray = false;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_object ||
        napi_is_array(env, value, &isArray) != napi_ok || !isArray)
        throw std::runtime_error("jobs must be an array of Job leases");
    uint32_t length = 0;
    if (napi_get_array_length(env, value, &length) != napi_ok || length > 1)
        throw std::runtime_error("jobs accepts at most one Job lease");
    for (uint32_t i = 0; i < length; i++) {
        napi_value item;
        if (napi_get_element(env, value, i, &item) != napi_ok)
            throw std::runtime_error("cannot read Job lease");
        void* data = nullptr;
        if (napi_unwrap(env, item, &data) != napi_ok || !data)
            throw std::runtime_error("jobs item is not a Job lease");
        auto* job = static_cast<JobState*>(data);
        if (job->closed || !job->handle)
            throw std::runtime_error("Job is closed");
        jobs.push_back(job->handle);
    }
    return jobs;
}

std::vector<std::pair<std::wstring, std::wstring>> ReadEnvironment(napi_env env, napi_value options) {
    std::vector<std::pair<std::wstring, std::wstring>> entries;
    if (!HasOwn(env, options, "environment")) return entries;
    napi_value value = GetOwn(env, options, "environment");
    napi_valuetype type;
    bool isArray = false;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_object ||
        napi_is_array(env, value, &isArray) != napi_ok || isArray)
        throw std::runtime_error("environment must be a plain object");
    for (const std::string& keyUtf8 : OwnKeys(env, value, "environment keys")) {
        if (keyUtf8.empty() || keyUtf8.find('=') != std::string::npos || keyUtf8.find('\0') != std::string::npos)
            throw std::runtime_error("environment key is invalid");
        std::wstring key = ToWide(keyUtf8, "environment key");
        if (!IsAllowedEnvironmentKey(key))
            throw std::runtime_error("environment key is not allowlisted");
        napi_value entryValue = GetOwn(env, value, keyUtf8.c_str());
        std::wstring entryText = ToWide(GetUtf8(env, entryValue, "environment value"), "environment value");
        if (entryText.find(L'\0') != std::wstring::npos)
            throw std::runtime_error("environment value contains NUL");
        entries.emplace_back(std::move(key), std::move(entryText));
    }
    return entries;
}

void AssertOnlyOptions(napi_env env, napi_value options) {
    static const char* const allowed[] = { "application", "args", "cwd", "environment", "jobs" };
    for (const std::string& key : OwnKeys(env, options, "option keys")) {
        bool ok = false;
        for (const char* name : allowed) if (key == name) { ok = true; break; }
        if (!ok) throw std::runtime_error("unexpected launcher option: " + key);
    }
}

struct LaunchSpec {
    std::wstring application;
    std::vector<std::wstring> args;
    std::wstring commandLine;
    std::wstring cwd;
    std::vector<wchar_t> environment;
    std::vector<HANDLE> jobs;
};

std::vector<std::wstring> ReadArgs(napi_env env, napi_value options) {
    napi_value value = GetOwn(env, options, "args");
    napi_valuetype type;
    bool isArray = false;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_object ||
        napi_is_array(env, value, &isArray) != napi_ok || !isArray)
        throw std::runtime_error("args must be an array of strings");
    uint32_t length = 0;
    if (napi_get_array_length(env, value, &length) != napi_ok || length > 64)
        throw std::runtime_error("args accepts at most 64 strings");
    std::vector<std::wstring> args;
    args.reserve(length);
    for (uint32_t i = 0; i < length; i++) {
        napi_value item;
        if (napi_get_element(env, value, i, &item) != napi_ok)
            throw std::runtime_error("cannot read argument");
        args.push_back(ToWide(GetUtf8(env, item, "argument"), "argument"));
    }
    return args;
}

void RequireExisting(const std::wstring& path, bool directory, const char* what) {
    DWORD attributes = GetFileAttributesW(path.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES)
        throw std::runtime_error(std::string(what) + " does not exist");
    const bool isDir = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
    if (isDir != directory)
        throw std::runtime_error(std::string(what) + (directory ? " must be a directory" : " must be a file"));
}

napi_value Launch(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 0;
        napi_value argv[1];
        napi_value self;
        argc = 1;
        if (napi_get_cb_info(env, info, &argc, argv, &self, nullptr) != napi_ok || argc != 1)
            throw std::runtime_error("launch requires one options object");
        napi_value options = argv[0];
        napi_valuetype optionsType;
        bool optionsIsArray = false;
        if (napi_typeof(env, options, &optionsType) != napi_ok || optionsType != napi_object ||
            napi_is_array(env, options, &optionsIsArray) != napi_ok || optionsIsArray)
            throw std::runtime_error("launch options must be a plain object");
        AssertOnlyOptions(env, options);
        if (!HasOwn(env, options, "application")) throw std::runtime_error("application is required");

        LaunchSpec spec;
        spec.application = ToWide(GetUtf8(env, GetOwn(env, options, "application"), "application"), "application");
        if (!IsAbsoluteDrivePath(spec.application))
            throw std::runtime_error("application must be an absolute Windows path without quotes");
        RequireExisting(spec.application, false, "application");

        if (HasOwn(env, options, "args")) spec.args = ReadArgs(env, options);
        spec.commandLine = BuildCommandLine(spec.application, spec.args);

        if (!HasOwn(env, options, "cwd")) throw std::runtime_error("cwd is required");
        spec.cwd = ToWide(GetUtf8(env, GetOwn(env, options, "cwd"), "cwd"), "cwd");
        if (!IsAbsoluteDrivePath(spec.cwd)) throw std::runtime_error("cwd must be an absolute directory path");
        RequireExisting(spec.cwd, true, "cwd");

        spec.environment = BuildEnvironmentBlock(ReadEnvironment(env, options));
        spec.jobs = ReadJobs(env, options);

        SIZE_T attributeBytes = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &attributeBytes);
        if (spec.jobs.empty()) attributeBytes = 0;
        std::vector<unsigned char> attributeStorage;
        LPPROC_THREAD_ATTRIBUTE_LIST attributes = nullptr;
        std::vector<HANDLE> jobList;
        if (!spec.jobs.empty()) {
            if (attributeBytes == 0 || GetLastError() != ERROR_INSUFFICIENT_BUFFER)
                throw std::runtime_error("cannot size process attribute list");
            attributeStorage.resize(attributeBytes);
            attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributeStorage.data());
            if (!InitializeProcThreadAttributeList(attributes, 1, 0, &attributeBytes))
                throw std::runtime_error("InitializeProcThreadAttributeList failed");
            jobList = spec.jobs;
            if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                    jobList.data(), jobList.size() * sizeof(HANDLE), nullptr, nullptr)) {
                DeleteProcThreadAttributeList(attributes);
                throw std::runtime_error("PROC_THREAD_ATTRIBUTE_JOB_LIST failed");
            }
        }
        struct AttributeGuard {
            LPPROC_THREAD_ATTRIBUTE_LIST value = nullptr;
            ~AttributeGuard() { if (value) DeleteProcThreadAttributeList(value); }
        } guard{attributes};

        STARTUPINFOEXW startup{};
        startup.StartupInfo.cb = sizeof(STARTUPINFOEXW);
        startup.lpAttributeList = attributes;
        std::vector<wchar_t> mutableCommand(spec.commandLine.begin(), spec.commandLine.end());
        mutableCommand.push_back(L'\0');
        std::vector<wchar_t> mutableEnvironment = spec.environment;
        PROCESS_INFORMATION created{};
        const DWORD flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW;
        if (!CreateProcessW(spec.application.c_str(), mutableCommand.data(), nullptr, nullptr, FALSE, flags,
                mutableEnvironment.data(), spec.cwd.c_str(), &startup.StartupInfo, &created))
            throw std::runtime_error("CreateProcessW failed for application");

        bool membershipOk = true;
        for (HANDLE job : spec.jobs) {
            BOOL member = FALSE;
            if (!IsProcessInJob(created.hProcess, job, &member) || !member) { membershipOk = false; break; }
        }
        if (!membershipOk) {
            TerminateProcess(created.hProcess, 1);
            WaitForSingleObject(created.hProcess, 5000);
            CloseHandle(created.hThread);
            CloseHandle(created.hProcess);
            throw std::runtime_error("created process is not a member of the requested Job");
        }

        napi_value object;
        if (napi_create_object(env, &object) != napi_ok) {
            TerminateProcess(created.hProcess, 1);
            WaitForSingleObject(created.hProcess, 5000);
            CloseHandle(created.hThread);
            CloseHandle(created.hProcess);
            throw std::runtime_error("cannot allocate process lease");
        }
        auto* state = new ProcessState{created.hProcess, created.hThread, false, false};
        if (napi_wrap(env, object, state, ProcessFinalize, nullptr, nullptr) != napi_ok) {
            delete state;
            throw std::runtime_error("cannot wrap process lease");
        }
        SetMethod(env, object, "inJob", ProcessInJob);
        SetMethod(env, object, "resume", ProcessResume);
        SetMethod(env, object, "waitExit", ProcessWaitExit);
        SetMethod(env, object, "terminate", ProcessTerminate);
        SetMethod(env, object, "close", ProcessClose);
        return object;
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value CreateJob(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 0;
        napi_value self;
        napi_get_cb_info(env, info, &argc, nullptr, &self, nullptr);
        if (argc != 0) throw std::runtime_error("createJob takes no arguments");
        HANDLE job = CreateJobObjectW(nullptr, nullptr);
        if (!job) throw std::runtime_error("CreateJobObjectW failed");
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
            CloseHandle(job);
            throw std::runtime_error("SetInformationJobObject kill-on-close failed");
        }
        return WrapJob(env, job);
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value MeasureCommandLine(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 1;
        napi_value argv[1];
        napi_value self;
        if (napi_get_cb_info(env, info, &argc, argv, &self, nullptr) != napi_ok || argc != 1)
            throw std::runtime_error("measureCommandLine requires one options object");
        napi_valuetype type;
        bool isArray = false;
        if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_object ||
            napi_is_array(env, argv[0], &isArray) != napi_ok || isArray)
            throw std::runtime_error("measureCommandLine options must be a plain object");
        napi_value options = argv[0];
        if (!HasOwn(env, options, "application")) throw std::runtime_error("application is required");
        std::wstring application = ToWide(GetUtf8(env, GetOwn(env, options, "application"), "application"), "application");
        if (!IsAbsoluteDrivePath(application))
            throw std::runtime_error("application must be an absolute Windows path without quotes");
        std::vector<std::wstring> args;
        if (HasOwn(env, options, "args")) args = ReadArgs(env, options);
        const std::wstring command = BuildCommandLine(application, args);
        napi_value result;
        napi_create_uint32(env, static_cast<uint32_t>(command.size() + 1), &result);
        return result;
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value ProcessInJob(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 0;
        napi_value argv[1];
        auto* state = UnwrapThis<ProcessState>(env, info, &argc, argv, 1);
        if (state->closed || !state->process) throw std::runtime_error("process lease is closed");
        if (argc != 1) throw std::runtime_error("inJob requires one Job lease");
        void* data = nullptr;
        if (napi_unwrap(env, argv[0], &data) != napi_ok || !data)
            throw std::runtime_error("inJob argument is not a Job lease");
        auto* job = static_cast<JobState*>(data);
        if (job->closed || !job->handle) throw std::runtime_error("Job is closed");
        BOOL member = FALSE;
        if (!IsProcessInJob(state->process, job->handle, &member))
            throw std::runtime_error("IsProcessInJob failed");
        return MakeBoolean(env, member != FALSE);
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value ProcessResume(napi_env env, napi_callback_info info) {
    try {
        auto* state = UnwrapThis<ProcessState>(env, info);
        if (state->closed || !state->thread) throw std::runtime_error("process lease is closed");
        if (state->resumed) throw std::runtime_error("process was already resumed");
        DWORD previous = ResumeThread(state->thread);
        if (previous == static_cast<DWORD>(-1)) throw std::runtime_error("ResumeThread failed");
        if (previous != 1) throw std::runtime_error("unexpected initial suspend count");
        state->resumed = true;
        return MakeBoolean(env, true);
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value ProcessWaitExit(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 0;
        napi_value argv[1];
        auto* state = UnwrapThis<ProcessState>(env, info, &argc, argv, 1);
        if (state->closed || !state->process) throw std::runtime_error("process lease is closed");
        if (argc != 1) throw std::runtime_error("waitExit requires a timeout in milliseconds");
        int32_t timeout = 0;
        napi_valuetype type;
        if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_number ||
            napi_get_value_int32(env, argv[0], &timeout) != napi_ok ||
            timeout < 0 || static_cast<uint32_t>(timeout) > kMaxExitWaitMs)
            throw std::runtime_error("waitExit timeout must be an integer in 0..60000 ms");
        DWORD wait = WaitForSingleObject(state->process, static_cast<DWORD>(timeout));
        napi_value result;
        napi_create_object(env, &result);
        napi_value exited;
        if (wait == WAIT_OBJECT_0) {
            DWORD exitCode = 0;
            if (!GetExitCodeProcess(state->process, &exitCode))
                throw std::runtime_error("GetExitCodeProcess failed");
            napi_get_boolean(env, true, &exited);
            napi_value code;
            napi_create_int32(env, static_cast<int32_t>(exitCode), &code);
            napi_set_named_property(env, result, "exited", exited);
            napi_set_named_property(env, result, "exitCode", code);
        } else if (wait == WAIT_TIMEOUT) {
            napi_get_boolean(env, false, &exited);
            napi_value nullValue;
            napi_get_null(env, &nullValue);
            napi_set_named_property(env, result, "exited", exited);
            napi_set_named_property(env, result, "exitCode", nullValue);
        } else {
            throw std::runtime_error("WaitForSingleObject failed");
        }
        return result;
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value ProcessTerminate(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 0;
        napi_value argv[1];
        auto* state = UnwrapThis<ProcessState>(env, info, &argc, argv, 1);
        if (state->closed || !state->process) throw std::runtime_error("process lease is closed");
        uint32_t code = 1;
        if (argc == 1) {
            napi_valuetype type;
            if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_number ||
                napi_get_value_uint32(env, argv[0], &code) != napi_ok)
                throw std::runtime_error("terminate code must be a number");
        }
        if (!TerminateProcess(state->process, code))
            throw std::runtime_error("TerminateProcess failed for retained original HANDLE");
        return MakeBoolean(env, true);
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value ProcessClose(napi_env env, napi_callback_info info) {
    try {
        auto* state = UnwrapThis<ProcessState>(env, info);
        if (!state->closed) {
            state->closed = true;
            if (state->process) { CloseHandle(state->process); state->process = nullptr; }
            if (state->thread) { CloseHandle(state->thread); state->thread = nullptr; }
        }
        napi_value undefined;
        napi_get_undefined(env, &undefined);
        return undefined;
    } catch (const std::exception& error) {
        ThrowError(env, error.what());
        return nullptr;
    }
}

napi_value Init(napi_env env, napi_value exports) {
    napi_value createJobFn, launchFn, measureFn, supported;
    napi_create_function(env, "createJob", NAPI_AUTO_LENGTH, CreateJob, nullptr, &createJobFn);
    napi_create_function(env, "launch", NAPI_AUTO_LENGTH, Launch, nullptr, &launchFn);
    napi_create_function(env, "measureCommandLine", NAPI_AUTO_LENGTH, MeasureCommandLine, nullptr, &measureFn);
    napi_get_boolean(env, true, &supported);
    napi_set_named_property(env, exports, "createJob", createJobFn);
    napi_set_named_property(env, exports, "launch", launchFn);
    napi_set_named_property(env, exports, "measureCommandLine", measureFn);
    napi_set_named_property(env, exports, "supported", supported);
    return exports;
}
} // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
