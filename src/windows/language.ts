import { useNicoSettings, type Language } from "./nicoSettings";

export type Text = (russian: string, english: string) => string;

const translations: Record<Language, Text> = {
  ru: (russian) => russian,
  en: (_russian, english) => english,
};

export function useText(): Text {
  return translations[useNicoSettings().language];
}

const errorTranslations: Record<string, string> = {
  "Консоль недоступна. Попробуй ещё раз.": "Console unavailable. Try again.",
  "Не удалось подключить окно консоли.": "Could not connect the console.",
  "Не удалось свернуть консоль.": "Could not hide the console.",
  "Укажи идентификатор модели.": "Enter a model ID.",
  "Введи API-ключ выбранного провайдера.": "Enter the provider's API key.",
  "Введи действительный API-ключ.": "Enter a valid API key.",
  "Сначала добавь API-ключ для этого провайдера.": "Add the provider's API key first.",
  "Не удалось настроить подключение.": "Could not set up the connection.",
  "Провайдер не ответил вовремя.": "Request timed out.",
  "Не удалось подключиться к провайдеру.": "Could not reach the provider.",
  "Провайдер не принял ключ. Проверь или замени его.": "API key rejected.",
  "Для запроса не хватает средств на счёте провайдера.": "Insufficient balance.",
  "У ключа нет доступа к выбранной модели или API.": "The key has no access to this model or API.",
  "Провайдер отклонил запрос. Проверь идентификатор модели и ключ.": "Request rejected. Check the model ID and key.",
  "Достигнут лимит провайдера. Проверь квоту или попробуй позже.": "Limit reached. Check your quota or try later.",
  "Провайдер не смог обработать запрос. Попробуй позже.": "Provider error. Try later.",
  "Не удалось прочитать ответ провайдера.": "Could not read the reply.",
  "Модель не вернула текст. Попробуй другую модель.": "No text returned. Try another model.",
  "Сообщение или история разговора слишком длинные.": "Message or chat history is too long.",
  "Дождись ответа или останови текущий запрос.": "Wait for the reply or stop the request.",
  "Запрос остановлен.": "Request stopped.",
  "Не удалось прочитать ключ из хранилища Windows.": "Could not read the key from Windows.",
  "Сохранённый ключ повреждён. Замени его.": "Saved key is invalid. Replace it.",
  "Не удалось сохранить ключ в хранилище Windows.": "Could not save the key in Windows.",
  "Не удалось удалить ключ из хранилища Windows.": "Could not delete the key from Windows.",
  "Системное хранилище ключей пока доступно только на Windows.": "Key storage is available only on Windows.",
  "Файл повреждён или слишком велик.": "File is damaged or too large.",
  "Перетащите файл заново.": "Drop the file again.",
  "Нужен файл изображения.": "Choose an image.",
  "Не удалось открыть файл.": "Could not open the file.",
  "Не удалось прочитать файл.": "Could not read the file.",
  "Формат не поддерживается.": "Unsupported format.",
  "Перетащите одно изображение.": "Drop one image.",
  "Не удалось прочитать изображение.": "Could not read the image.",
  "Не удалось конвертировать изображение.": "Could not convert the image.",
  "Выберите другой формат.": "Choose a different format.",
  "Не найдена папка изображения.": "Image folder not found.",
  "Не удалось прочитать имя файла.": "Could not read the file name.",
  "Не удалось записать файл рядом с оригиналом.": "Could not save beside the original.",
  "Не удалось записать файл.": "Could not write the file.",
  "Не удалось сохранить результат.": "Could not save the result.",
  "Не удалось подобрать свободное имя.": "No available file name.",
  "Не удалось сохранить файл.": "Could not save the file.",
  "Камера поддерживает JPEG, PNG и WebP.": "Camera supports JPEG, PNG and WebP.",
  "Копия без метаданных доступна только для статичных фото.": "Metadata removal works for still images only.",
  "Откройте фото через кнопку камеры.": "Open the photo via the camera button.",
  "Не удалось прочитать фото.": "Could not read the photo.",
  "Не удалось сохранить копию.": "Could not save a copy.",
  "Карман недоступен.": "Pocket is unavailable.",
  "Файл перемещён или удалён.": "File was moved or deleted.",
  "Нужны файлы, не папки.": "Drop files, not folders.",
  "Не удалось перетащить файлы.": "Could not drag the files.",
};

export function localizeError(message: string, t: Text): string {
  return t(message, Object.prototype.hasOwnProperty.call(errorTranslations, message)
    ? errorTranslations[message] : message);
}
