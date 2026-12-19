#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <node_api.h>
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#ifndef PROC_THREAD_ATTRIBUTE_JOB_LIST
#define PROC_THREAD_ATTRIBUTE_JOB_LIST 0x0002000D
#endif

namespace {
struct Work {
    napi_deferred deferred = nullptr;
    napi_async_work async = nullptr;
    std::atomic<bool> cancelled{false};
    std::atomic<bool> completed{false};
    std::atomic<bool> nativeFinished{false};
    std::wstring nodePath;
    std::wstring scriptPath;
    std::wstring markerPath;
    std::wstring commandLine;
    std::vector<std::pair<std::wstring, std::wstring>> environmentOverride;
    bool hasEnvironmentOverride = false;
    std::wstring startedSignalPath;
    std::wstring createdSignalPath;
    uint32_t delayBeforeMs = 0;
    uint32_t delayAfterCreateMs = 0;
    uint32_t environmentCharacters = 0;
    bool created = false;
    bool markerWritten = false;
    std::string status = "failed";
    std::string error;
};

struct UniqueHandle {
    HANDLE value = nullptr;
    UniqueHandle() = default;
    explicit UniqueHandle(HANDLE h) : value(h) {}
    ~UniqueHandle() { reset(); }
    UniqueHandle(const UniqueHandle&) = delete;
    UniqueHandle& operator=(const UniqueHandle&) = delete;
    HANDLE get() const { return value; }
    explicit operator bool() const { return value != nullptr && value != INVALID_HANDLE_VALUE; }
    HANDLE release() { HANDLE h = value; value = nullptr; return h; }
    void reset(HANDLE h = nullptr) {
        if (value != nullptr && value != INVALID_HANDLE_VALUE) CloseHandle(value);
        value = h;
    }
};

void ThrowIf(bool condition, const char* message) {
    if (condition) throw std::runtime_error(message);
}

std::string GetString(napi_env env, napi_value object, const char* key, size_t maxBytes = 32760) {
    napi_value value;
    if (napi_get_named_property(env, object, key, &value) != napi_ok) throw std::runtime_error(std::string("missing option: ") + key);
    napi_valuetype type;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_string) throw std::runtime_error(std::string("option must be string: ") + key);
    size_t length = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length == 0 || length > maxBytes)
        throw std::runtime_error(std::string("invalid string option: ") + key);
    std::string result(length + 1, '\0');
    if (napi_get_value_string_utf8(env, value, result.data(), result.size(), &length) != napi_ok)
        throw std::runtime_error(std::string("cannot read option: ") + key);
    result.resize(length);
    return result;
}

uint32_t GetDelay(napi_env env, napi_value object, const char* key) {
    napi_value value;
    if (napi_get_named_property(env, object, key, &value) != napi_ok) throw std::runtime_error(std::string("missing option: ") + key);
    napi_valuetype type;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_number) throw std::runtime_error(std::string("option must be number: ") + key);
    double number = 0;
    if (napi_get_value_double(env, value, &number) != napi_ok || !std::isfinite(number) ||
        std::floor(number) != number || number < 0 || number > 5000)
        throw std::runtime_error(std::string("delay outside 0..5000ms: ") + key);
    return static_cast<uint32_t>(number);
}

std::wstring ToWide(const std::string& value) {
    int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), nullptr, 0);
    if (count <= 0) throw std::runtime_error("invalid UTF-8 path");
    std::wstring result(static_cast<size_t>(count), L'\0');
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), result.data(), count) != count)
        throw std::runtime_error("cannot convert UTF-8 path");
    return result;
}

std::wstring Quote(const std::wstring& value) {
    if (value.find(L'"') != std::wstring::npos || value.find(L'\0') != std::wstring::npos)
        throw std::runtime_error("invalid quote or NUL in command path");
    return L"\"" + value + L"\"";
}

std::wstring BuildCommandLine(const std::wstring& node, const std::wstring& script, const std::wstring& marker) {
    std::wstring command = Quote(node) + L" " + Quote(script) + L" " + Quote(marker);
    if (command.size() + 1 > 32767)
        throw std::runtime_error("command line exceeds 32767 UTF-16 characters including NUL");
    return command;
}

void AddOptionalEnvironmentOverride(napi_env env, napi_value object, const char* key, Work& work) {
    bool has = false;
    if (napi_has_named_property(env, object, key, &has) != napi_ok)
        throw std::runtime_error("cannot inspect environment override");
    if (!has) return;
    napi_value value;
    if (napi_get_named_property(env, object, key, &value) != napi_ok)
        throw std::runtime_error("cannot read environment override");
    napi_valuetype type;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_string)
        throw std::runtime_error(std::string("environment override must be string: ") + key);
    size_t length = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length > 32760)
        throw std::runtime_error(std::string("environment override too long: ") + key);
    if (length == 0) return;
    std::string raw(length + 1, '\0');
    if (napi_get_value_string_utf8(env, value, raw.data(), raw.size(), &length) != napi_ok)
        throw std::runtime_error(std::string("cannot read environment override: ") + key);
    raw.resize(length);
    work.environmentOverride.emplace_back(ToWide(key), ToWide(raw));
}

void ReadEnvironmentOverride(napi_env env, napi_value options, Work& work) {
    bool has = false;
    if (napi_has_named_property(env, options, "environmentOverride", &has) != napi_ok)
        throw std::runtime_error("cannot inspect environmentOverride");
    if (!has) return;
    napi_value object;
    if (napi_get_named_property(env, options, "environmentOverride", &object) != napi_ok)
        throw std::runtime_error("cannot read environmentOverride");
    napi_valuetype type;
    bool isArray = false;
    if (napi_typeof(env, object, &type) != napi_ok || type != napi_object ||
        napi_is_array(env, object, &isArray) != napi_ok || isArray)
        throw std::runtime_error("environmentOverride must be a plain object");
    work.hasEnvironmentOverride = true;
    const char* keys[] = { "SystemRoot", "TEMP", "TMP", "WINDIR", "WEAVESPACE_H08_SECRET_CANARY" };
    for (const char* key : keys) AddOptionalEnvironmentOverride(env, object, key, work);
}

bool IsAbsoluteDrivePath(const std::wstring& path) {
    return path.size() >= 3 && ((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) &&
        path[1] == L':' && (path[2] == L'\\' || path[2] == L'/') &&
        path.find(L'"') == std::wstring::npos && path.find(L'\0') == std::wstring::npos;
}

std::wstring FileName(const std::wstring& path) {
    const size_t at = path.find_last_of(L"\\/");
    return at == std::wstring::npos ? path : path.substr(at + 1);
}

std::wstring ParentDirectory(const std::wstring& path) {
    const size_t at = path.find_last_of(L"\\/");
    if (at == std::wstring::npos || at == 0) throw std::runtime_error("path has no parent directory");
    return path.substr(0, at);
}

bool Exists(const std::wstring& path) {
    return GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES;
}

bool IsDirectory(const std::wstring& path) {
    const DWORD attributes = GetFileAttributesW(path.c_str());
    return attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
}

void ValidateOptions(Work& work, napi_env env, napi_value options) {
    work.nodePath = ToWide(GetString(env, options, "nodePath"));
    work.scriptPath = ToWide(GetString(env, options, "scriptPath"));
    work.markerPath = ToWide(GetString(env, options, "markerPath"));
    work.startedSignalPath = ToWide(GetString(env, options, "startedSignalPath"));
    work.createdSignalPath = ToWide(GetString(env, options, "createdSignalPath"));
    work.delayBeforeMs = GetDelay(env, options, "delayBeforeMs");
    work.delayAfterCreateMs = GetDelay(env, options, "delayAfterCreateMs");

    ThrowIf(!IsAbsoluteDrivePath(work.nodePath) || !IsAbsoluteDrivePath(work.scriptPath) ||
        !IsAbsoluteDrivePath(work.markerPath) || !IsAbsoluteDrivePath(work.startedSignalPath) ||
        !IsAbsoluteDrivePath(work.createdSignalPath), "all paths must be absolute Windows paths without quotes");
    work.commandLine = BuildCommandLine(work.nodePath, work.scriptPath, work.markerPath);
    ReadEnvironmentOverride(env, options, work);
    ThrowIf(_wcsicmp(FileName(work.nodePath).c_str(), L"node.exe") != 0, "only node.exe is accepted");
    ThrowIf(FileName(work.scriptPath) != L"async-marker-fixture.cjs", "only the fixed inert marker fixture is accepted");
    ThrowIf(!Exists(work.nodePath) || IsDirectory(work.nodePath) || !Exists(work.scriptPath) || IsDirectory(work.scriptPath),
        "Node executable or fixed fixture is missing");
    const std::wstring markerDirectory = ParentDirectory(work.markerPath);
    ThrowIf(!IsDirectory(markerDirectory), "marker directory is missing");
    ThrowIf(_wcsicmp(markerDirectory.c_str(), ParentDirectory(work.startedSignalPath).c_str()) != 0 ||
        _wcsicmp(markerDirectory.c_str(), ParentDirectory(work.createdSignalPath).c_str()) != 0,
        "marker and signals must share one test directory");
    ThrowIf(Exists(work.markerPath) || Exists(work.startedSignalPath) || Exists(work.createdSignalPath),
        "marker and signal paths must be fresh");
    ThrowIf(_wcsicmp(work.markerPath.c_str(), work.startedSignalPath.c_str()) == 0 ||
        _wcsicmp(work.markerPath.c_str(), work.createdSignalPath.c_str()) == 0 ||
        _wcsicmp(work.startedSignalPath.c_str(), work.createdSignalPath.c_str()) == 0,
        "marker and signal paths must be distinct");
}

std::wstring GetEnvironmentValue(const wchar_t* key) {
    DWORD needed = GetEnvironmentVariableW(key, nullptr, 0);
    if (needed == 0) return L"";
    std::vector<wchar_t> value(needed);
    DWORD copied = GetEnvironmentVariableW(key, value.data(), needed);
    if (copied == 0 || copied >= needed) throw std::runtime_error("cannot read minimal environment");
    return std::wstring(value.data(), copied);
}

std::vector<wchar_t> BuildEnvironmentBlock(const std::vector<std::pair<std::wstring, std::wstring>>& source) {
    const wchar_t* allowed[] = { L"SystemRoot", L"TEMP", L"TMP", L"WINDIR" };
    std::vector<std::wstring> entries;
    for (const wchar_t* key : allowed) {
        const std::wstring* selected = nullptr;
        for (const auto& candidate : source) {
            if (_wcsicmp(candidate.first.c_str(), key) == 0) {
                if (selected) throw std::runtime_error("duplicate environment key");
                selected = &candidate.second;
            }
        }
        if (selected && !selected->empty()) {
            if (selected->find(L'\0') != std::wstring::npos)
                throw std::runtime_error("environment value contains NUL");
            entries.push_back(std::wstring(key) + L"=" + *selected);
        }
    }
    std::sort(entries.begin(), entries.end(), [](const std::wstring& a, const std::wstring& b) {
        return _wcsicmp(a.c_str(), b.c_str()) < 0;
    });
    std::vector<wchar_t> block;
    for (const auto& entry : entries) {
        block.insert(block.end(), entry.begin(), entry.end());
        block.push_back(L'\0');
    }
    block.push_back(L'\0');
    if (block.size() == 1) block.push_back(L'\0');
    if (block.size() > 32767)
        throw std::runtime_error("environment block exceeds 32767 UTF-16 characters");
    return block;
}

std::vector<wchar_t> BuildMinimalEnvironment() {
    const wchar_t* keys[] = { L"SystemRoot", L"TEMP", L"TMP", L"WINDIR" };
    std::vector<std::pair<std::wstring, std::wstring>> source;
    for (const wchar_t* key : keys) {
        std::wstring value = GetEnvironmentValue(key);
        if (!value.empty()) source.emplace_back(key, value);
    }
    return BuildEnvironmentBlock(source);
}

void WriteSignal(const std::wstring& path) {
    UniqueHandle file(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (!file) throw std::runtime_error("cannot create operation signal file");
    const char marker[] = "ready";
    DWORD written = 0;
    if (!WriteFile(file.get(), marker, static_cast<DWORD>(sizeof(marker) - 1), &written, nullptr) ||
        written != sizeof(marker) - 1 || !FlushFileBuffers(file.get()))
        throw std::runtime_error("cannot write operation signal file");
}

void TerminateAndWait(HANDLE process) {
    if (process == nullptr || process == INVALID_HANDLE_VALUE) return;
    if (WaitForSingleObject(process, 0) == WAIT_OBJECT_0) return;
    if (!TerminateProcess(process, 1) && GetLastError() != ERROR_ACCESS_DENIED)
        throw std::runtime_error("TerminateProcess failed for original process HANDLE");
    if (WaitForSingleObject(process, 5000) != WAIT_OBJECT_0)
        throw std::runtime_error("process exit not confirmed after termination");
}

void Execute(napi_env, void* data) {
    auto work = *static_cast<std::shared_ptr<Work>*>(data);
    struct FinishGuard { Work& work; ~FinishGuard() { work.nativeFinished.store(true); } } finish{*work};
    UniqueHandle job;
    UniqueHandle process;
    UniqueHandle thread;
    try {
        if (work->cancelled.load()) {
            work->status = "cancelled-before-create";
            return;
        }
        WriteSignal(work->startedSignalPath);
        if (work->delayBeforeMs) Sleep(work->delayBeforeMs);
        if (work->cancelled.load()) {
            work->status = "cancelled-before-create";
            return;
        }

        job.reset(CreateJobObjectW(nullptr, nullptr));
        if (!job) throw std::runtime_error("CreateJobObjectW failed");
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(job.get(), JobObjectExtendedLimitInformation, &limits, sizeof(limits)))
            throw std::runtime_error("SetInformationJobObject failed");

        SIZE_T attributeBytes = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &attributeBytes);
        if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || attributeBytes == 0)
            throw std::runtime_error("cannot size process attribute list");
        std::vector<unsigned char> attributeStorage(attributeBytes);
        auto attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributeStorage.data());
        if (!InitializeProcThreadAttributeList(attributes, 1, 0, &attributeBytes))
            throw std::runtime_error("InitializeProcThreadAttributeList failed");
        struct AttributeGuard {
            LPPROC_THREAD_ATTRIBUTE_LIST value;
            ~AttributeGuard() { if (value) DeleteProcThreadAttributeList(value); }
        } attributeGuard{attributes};

        HANDLE jobs[1] = { job.get() };
        if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs, sizeof(jobs), nullptr, nullptr))
            throw std::runtime_error("PROC_THREAD_ATTRIBUTE_JOB_LIST failed");

        STARTUPINFOEXW startup{};
        startup.StartupInfo.cb = sizeof(startup);
        startup.lpAttributeList = attributes;
        PROCESS_INFORMATION created{};
        std::vector<wchar_t> mutableCommand(work->commandLine.begin(), work->commandLine.end());
        mutableCommand.push_back(L'\0');
        std::vector<wchar_t> environment = work->hasEnvironmentOverride ?
            BuildEnvironmentBlock(work->environmentOverride) : BuildMinimalEnvironment();
        work->environmentCharacters=static_cast<uint32_t>(environment.size());
        const std::wstring workingDirectory = ParentDirectory(work->scriptPath);
        const DWORD flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW;
        if (!CreateProcessW(work->nodePath.c_str(), mutableCommand.data(), nullptr, nullptr, FALSE, flags,
            environment.data(), workingDirectory.c_str(), &startup.StartupInfo, &created))
            throw std::runtime_error("CreateProcessW failed");
        process.reset(created.hProcess);
        thread.reset(created.hThread);

        BOOL inJob = FALSE;
        if (!IsProcessInJob(process.get(), job.get(), &inJob) || !inJob)
            throw std::runtime_error("original process HANDLE did not confirm creation-time Job membership");
        work->created = true;
        WriteSignal(work->createdSignalPath);

        if (work->delayAfterCreateMs) Sleep(work->delayAfterCreateMs);
        if (work->cancelled.load()) {
            TerminateAndWait(process.get());
            work->status = "cancelled-after-create";
            return;
        }

        DWORD previousSuspendCount = ResumeThread(thread.get());
        if (previousSuspendCount == static_cast<DWORD>(-1))
            throw std::runtime_error("ResumeThread failed");
        if (previousSuspendCount != 1)
            throw std::runtime_error("unexpected initial suspend count");
        if (WaitForSingleObject(process.get(), 5000) != WAIT_OBJECT_0) {
            TerminateAndWait(process.get());
            throw std::runtime_error("marker child did not exit within deadline");
        }
        DWORD exitCode = 1;
        if (!GetExitCodeProcess(process.get(), &exitCode))
            throw std::runtime_error("GetExitCodeProcess failed");
        work->markerWritten = Exists(work->markerPath);
        if (exitCode != 0 || !work->markerWritten)
            throw std::runtime_error("marker child exit or marker evidence missing");
        work->status = "completed";
    } catch (const std::exception& error) {
        try { TerminateAndWait(process.get()); } catch (...) {}
        work->status = "failed";
        work->error = error.what();
    } catch (...) {
        try { TerminateAndWait(process.get()); } catch (...) {}
        work->status = "failed";
        work->error = "unknown native worker failure";
    }
}

napi_value MakeString(napi_env env, const std::string& value) {
    napi_value result;
    napi_create_string_utf8(env, value.c_str(), value.size(), &result);
    return result;
}

void SetProperty(napi_env env, napi_value object, const char* name, napi_value value) {
    napi_set_named_property(env, object, name, value);
}

void FinalizeToken(napi_env, void* data, void*) {
    delete static_cast<std::shared_ptr<Work>*>(data);
}

void Complete(napi_env env, napi_status status, void* data) {
    auto* holder = static_cast<std::shared_ptr<Work>*>(data);
    auto work = *holder;
    if (status != napi_ok && work->status == "completed") work->status = "failed";
    work->completed.store(true);

    napi_value result;
    napi_create_object(env, &result);
    SetProperty(env, result, "status", MakeString(env, work->status));
    napi_value created;
    napi_get_boolean(env, work->created, &created);
    SetProperty(env, result, "created", created);
    napi_value markerWritten;
    napi_get_boolean(env, work->markerWritten, &markerWritten);
    SetProperty(env, result, "markerWritten", markerWritten);
    SetProperty(env, result, "error", MakeString(env, work->error));
    napi_value commandLineCharacters;
    napi_create_uint32(env, static_cast<uint32_t>(work->commandLine.size() + 1), &commandLineCharacters);
    SetProperty(env, result, "commandLineCharacters", commandLineCharacters);
    napi_value environmentCharacters;
    napi_create_uint32(env, work->environmentCharacters, &environmentCharacters);
    SetProperty(env, result, "environmentCharacters", environmentCharacters);
    napi_resolve_deferred(env, work->deferred, result);
    napi_delete_async_work(env, work->async);
    delete holder;
}

napi_value MeasureCommandLine(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc != 1) {
        napi_throw_type_error(env, "EINVAL", "measureCommandLine requires one options object");
        return nullptr;
    }
    try {
        const std::wstring node = ToWide(GetString(env, argv[0], "nodePath"));
        const std::wstring script = ToWide(GetString(env, argv[0], "scriptPath"));
        const std::wstring marker = ToWide(GetString(env, argv[0], "markerPath"));
        ThrowIf(!IsAbsoluteDrivePath(node) || !IsAbsoluteDrivePath(script) || !IsAbsoluteDrivePath(marker),
            "all measured paths must be absolute Windows paths without quotes");
        const std::wstring command = BuildCommandLine(node, script, marker);
        napi_value result;
        napi_create_uint32(env, static_cast<uint32_t>(command.size() + 1), &result);
        return result;
    } catch (const std::exception& error) {
        napi_throw_error(env, "EINVAL", error.what());
        return nullptr;
    }
}

napi_value Start(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc != 1) {
        napi_throw_type_error(env, "EINVAL", "start requires one options object");
        return nullptr;
    }
    try {
        auto work = std::make_shared<Work>();
        ValidateOptions(*work, env, argv[0]);

        napi_value promise;
        if (napi_create_promise(env, &work->deferred, &promise) != napi_ok)
            throw std::runtime_error("cannot create operation promise");

        auto* asyncHolder = new std::shared_ptr<Work>(work);
        napi_value resourceName = MakeString(env, "terminal-native-async-probe");
        if (napi_create_async_work(env, nullptr, resourceName, Execute, Complete, asyncHolder, &work->async) != napi_ok) {
            delete asyncHolder;
            throw std::runtime_error("cannot create async native work");
        }

        auto* tokenHolder = new std::shared_ptr<Work>(work);
        napi_value token;
        if (napi_create_external(env, tokenHolder, FinalizeToken, nullptr, &token) != napi_ok) {
            delete tokenHolder;
            napi_delete_async_work(env, work->async);
            delete asyncHolder;
            throw std::runtime_error("cannot create cancellation token");
        }

        napi_value result;
        if (napi_create_object(env, &result) != napi_ok) {
            napi_delete_async_work(env, work->async);
            delete asyncHolder;
            throw std::runtime_error("cannot create operation result object");
        }
        SetProperty(env, result, "promise", promise);
        SetProperty(env, result, "token", token);
        if (napi_queue_async_work(env, work->async) != napi_ok) {
            napi_delete_async_work(env, work->async);
            delete asyncHolder;
            napi_throw_error(env, "EQUEUE", "cannot queue native async work");
            return nullptr;
        }
        return result;
    } catch (const std::exception& error) {
        napi_throw_error(env, "EINVAL", error.what());
        return nullptr;
    }
}

napi_value Cancel(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc != 1) {
        napi_throw_type_error(env, "EINVAL", "cancel requires one opaque token");
        return nullptr;
    }
    void* data = nullptr;
    if (napi_get_value_external(env, argv[0], &data) != napi_ok || data == nullptr) {
        napi_throw_type_error(env, "EINVAL", "invalid cancellation token");
        return nullptr;
    }
    auto* holder = static_cast<std::shared_ptr<Work>*>(data);
    auto work = *holder;
    const bool accepted = !work->completed.load() && !work->nativeFinished.load() && !work->cancelled.exchange(true);
    napi_value result;
    napi_get_boolean(env, accepted, &result);
    return result;
}

napi_value Init(napi_env env, napi_value exports) {
    napi_value start;
    napi_value cancel;
    napi_value measureCommandLine;
    napi_create_function(env, "start", NAPI_AUTO_LENGTH, Start, nullptr, &start);
    napi_create_function(env, "cancel", NAPI_AUTO_LENGTH, Cancel, nullptr, &cancel);
    napi_create_function(env, "measureCommandLine", NAPI_AUTO_LENGTH, MeasureCommandLine, nullptr, &measureCommandLine);
    SetProperty(env, exports, "start", start);
    SetProperty(env, exports, "cancel", cancel);
    SetProperty(env, exports, "measureCommandLine", measureCommandLine);
    return exports;
}
} // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
