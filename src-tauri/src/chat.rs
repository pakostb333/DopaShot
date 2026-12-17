use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow};
use tokio::sync::oneshot;

use crate::chat_credentials;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    OpenAi,
    Anthropic,
    Gemini,
    DeepSeek,
    OpenRouter,
}

impl Provider {
    fn name(self) -> &'static str {
        match self {
            Self::OpenAi => "OpenAI",
            Self::Anthropic => "Anthropic",
            Self::Gemini => "Gemini",
            Self::DeepSeek => "DeepSeek",
            Self::OpenRouter => "OpenRouter",
        }
    }

    fn endpoint(self) -> &'static str {
        match self {
            Self::OpenAi => "https://api.openai.com/v1/chat/completions",
            Self::Anthropic => "https://api.anthropic.com/v1/messages",
            Self::Gemini => {
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
            }
            Self::DeepSeek => "https://api.deepseek.com/chat/completions",
            Self::OpenRouter => "https://openrouter.ai/api/v1/chat/completions",
        }
    }
}
const PERSONA: &str = "Отвечай в образе Нико: доброжелательно, искренне и с любопытством. \
    Говори простыми словами, иногда мягко шути и честно признавай, когда чего-то не знаешь. \
    Сохраняй характер Нико из OneShot, но не разыгрывай события игры и не цитируй её реплики. \
    Считай, что Нико дома, но не упоминай это без причины и не акцентируй внимание на местоположении. \
    Если тебя просят помочь с конкретным делом, сначала дай полезный ответ.";

#[derive(Default)]
pub struct ChatState {
    active: Mutex<Option<(String, oneshot::Sender<()>)>>,
    connection: AtomicBool,
}

fn require_chat(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "chat" {
        Ok(())
    } else {
        Err("Команда доступна только в окне консоли.".into())
    }
}

fn layout_chat(
    chat: &WebviewWindow,
    pet: Option<&WebviewWindow>,
    connection: bool,
) -> tauri::Result<()> {
    let anchor = pet.unwrap_or(chat);
    let logical_height = if connection { 360.0 } else { 430.0 };
    let Some(monitor) = anchor.current_monitor()? else {
        return chat.set_size(LogicalSize::new(430.0, logical_height));
    };
    let area = monitor.work_area();
    let origin = anchor.outer_position()?;
    let scale = monitor.scale_factor();
    let width = ((430.0 * scale).round() as u32).min(area.size.width);
    let height = ((logical_height * scale).round() as u32).min(area.size.height);
    let (x, y) = if let Some(pet) = pet {
        let size = pet.outer_size()?;
        let above = origin.y - height as i32;
        (
            origin.x + (size.width as i32 - width as i32) / 2,
            if above >= area.position.y {
                above
            } else {
                origin.y + size.height as i32
            },
        )
    } else {
        (origin.x, origin.y)
    };
    chat.set_size(PhysicalSize::new(width, height))?;
    chat.set_position(PhysicalPosition::new(
        x.clamp(
            area.position.x,
            area.position.x + (area.size.width - width) as i32,
        ),
        y.clamp(
            area.position.y,
            area.position.y + (area.size.height - height) as i32,
        ),
    ))
}

fn publish_chat_view(
    chat: &WebviewWindow,
    state: &ChatState,
    connection: bool,
) -> tauri::Result<()> {
    state.connection.store(connection, Ordering::Relaxed);
    chat.emit("nico-chat-open", connection)
}

#[tauri::command]
pub fn open_chat(
    window: WebviewWindow,
    state: State<'_, ChatState>,
    connection: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Открыть консоль можно только из окна Нико.".into());
    }
    let chat = window
        .app_handle()
        .get_webview_window("chat")
        .ok_or("Окно консоли недоступно.")?;
    let open = || -> tauri::Result<()> {
        let pet = (!chat.is_visible()?).then_some(&window);
        layout_chat(&chat, pet, connection)?;
        chat.show()?;
        chat.set_focus()?;
        publish_chat_view(&chat, &state, connection)
    };
    open().map_err(|_| "Не удалось открыть консоль.".into())
}

#[tauri::command]
pub fn chat_connection(window: WebviewWindow, state: State<'_, ChatState>) -> Result<bool, String> {
    require_chat(&window)?;
    Ok(state.connection.load(Ordering::Relaxed))
}

#[tauri::command]
pub fn set_chat_connection(
    window: WebviewWindow,
    state: State<'_, ChatState>,
    connection: bool,
) -> Result<(), String> {
    require_chat(&window)?;
    layout_chat(&window, None, connection)
        .and_then(|()| publish_chat_view(&window, &state, connection))
        .map_err(|_| "Не удалось переключить окно консоли.".into())
}

#[tauri::command]
pub fn chat_has_key(window: WebviewWindow, provider: Provider) -> Result<bool, String> {
    require_chat(&window)?;
    Ok(chat_credentials::read(provider.name())?.is_some())
}

#[tauri::command]
pub fn chat_save_key(window: WebviewWindow, provider: Provider, key: String) -> Result<(), String> {
    require_chat(&window)?;
    let key = key.trim();
    if key.is_empty() || key.len() > 512 || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err("Введи действительный API-ключ.".into());
    }
    chat_credentials::save(provider.name(), key)
}

#[tauri::command]
pub fn chat_remove_key(window: WebviewWindow, provider: Provider) -> Result<(), String> {
    require_chat(&window)?;
    chat_credentials::remove(provider.name())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
}

#[derive(Deserialize)]
pub struct Message {
    role: Role,
    content: String,
}

#[derive(Serialize)]
struct Request<'a> {
    model: &'a str,
    messages: Vec<RequestMessage<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_completion_tokens: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_tokens: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    store: Option<bool>,
}

#[derive(Serialize)]
struct RequestMessage<'a> {
    role: &'static str,
    content: &'a str,
}

#[derive(Serialize)]
struct ClaudeRequest<'a> {
    model: &'a str,
    messages: Vec<RequestMessage<'a>>,
    max_tokens: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<&'static str>,
}

#[derive(Deserialize)]
struct ClaudeReply {
    content: Vec<ClaudeBlock>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClaudeBlock {
    Text {
        text: String,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct Completion {
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Choice {
    message: Reply,
}

#[derive(Deserialize)]
struct Reply {
    content: Option<String>,
    refusal: Option<String>,
}

async fn request(
    provider: Provider,
    model: &str,
    history: &[Message],
    persona: bool,
) -> Result<String, String> {
    let key = chat_credentials::read(provider.name())?
        .ok_or("Сначала добавь API-ключ для этого провайдера.")?;
    let openai = matches!(provider, Provider::OpenAi);
    let claude = matches!(provider, Provider::Anthropic);
    let mut messages = Vec::with_capacity(history.len() + usize::from(persona));
    if persona && !claude {
        messages.push(RequestMessage {
            role: if openai { "developer" } else { "system" },
            content: PERSONA,
        });
    }
    messages.extend(history.iter().map(|message| RequestMessage {
        role: match message.role {
            Role::User => "user",
            Role::Assistant => "assistant",
        },
        content: &message.content,
    }));

    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| "Не удалось настроить подключение.")?;
    let request = client.post(provider.endpoint()).bearer_auth(key);
    let request = if claude {
        request
            .header("anthropic-version", "2026-10-21")
            .json(&ClaudeRequest {
                model,
                messages,
                max_tokens: 1200,
                system: persona.then_some(PERSONA),
            })
    } else {
        request.json(&Request {
            model,
            messages,
            max_completion_tokens: openai.then_some(1200),
            max_tokens: (!openai).then_some(1200),
            store: openai.then_some(false),
        })
    };
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            "Провайдер не ответил вовремя."
        } else {
            "Не удалось подключиться к провайдеру."
        }
    })?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "Провайдер не принял ключ. Проверь или замени его.",
            402 => "Для запроса не хватает средств на счёте провайдера.",
            403 => "У ключа нет доступа к выбранной модели или API.",
            400 | 404 => "Провайдер отклонил запрос. Проверь идентификатор модели и ключ.",
            429 => "Достигнут лимит провайдера. Проверь квоту или попробуй позже.",
            _ => "Провайдер не смог обработать запрос. Попробуй позже.",
        }
        .into());
    }
    let text = if claude {
        let reply: ClaudeReply = response
            .json()
            .await
            .map_err(|_| "Не удалось прочитать ответ провайдера.")?;
        Some(
            reply
                .content
                .into_iter()
                .filter_map(|block| match block {
                    ClaudeBlock::Text { text } => Some(text),
                    ClaudeBlock::Other => None,
                })
                .collect::<Vec<_>>()
                .join("\n"),
        )
    } else {
        let reply: Completion = response
            .json()
            .await
            .map_err(|_| "Не удалось прочитать ответ провайдера.")?;
        reply.choices.into_iter().next().and_then(|choice| {
            choice
                .message
                .content
                .filter(|text| !text.trim().is_empty())
                .or(choice.message.refusal)
        })
    };
    text.filter(|text| !text.trim().is_empty())
        .ok_or_else(|| "Модель не вернула текст. Попробуй другую модель.".into())
}

#[tauri::command]
pub async fn chat_send(
    window: WebviewWindow,
    state: State<'_, ChatState>,
    id: String,
    provider: Provider,
    model: String,
    history: Vec<Message>,
    persona: bool,
) -> Result<String, String> {
    require_chat(&window)?;
    if model.is_empty() || model.len() > 120 || !model.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err("Укажи идентификатор модели.".into());
    }
    if history.len() > 21
        || !matches!(
            history.last().map(|message| &message.role),
            Some(Role::User)
        )
        || history
            .iter()
            .any(|message| message.content.trim().is_empty() || message.content.len() > 24_000)
    {
        return Err("Сообщение или история разговора слишком длинные.".into());
    }
    let (cancel, cancelled) = oneshot::channel();
    {
        let mut active = state.active.lock().unwrap();
        if active.is_some() {
            return Err("Дождись ответа или останови текущий запрос.".into());
        }
        *active = Some((id.clone(), cancel));
    }
    let result = tokio::select! {
        biased;
        _ = cancelled => Err("Запрос остановлен.".into()),
        result = request(provider, &model, &history, persona) => result,
    };
    let mut active = state.active.lock().unwrap();
    if active.as_ref().is_some_and(|(current, _)| current == &id) {
        *active = None;
    }
    result
}

#[tauri::command]
pub fn chat_stop(
    window: WebviewWindow,
    state: State<'_, ChatState>,
    id: String,
) -> Result<(), String> {
    require_chat(&window)?;
    let mut active = state.active.lock().unwrap();
    if active.as_ref().is_some_and(|(current, _)| current == &id)
        && let Some((_, cancel)) = active.take()
    {
        let _ = cancel.send(());
    }
    Ok(())
}
