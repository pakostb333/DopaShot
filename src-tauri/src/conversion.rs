use std::{
    ffi::OsString,
    fs::File,
    io::{BufReader, BufWriter, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use exif::{In, Reader as ExifReader, Tag, Value};
use image::{
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, Rgb, RgbImage,
    codecs::{jpeg::JpegEncoder, png::PngDecoder, webp::WebPDecoder},
    imageops::FilterType,
};
use serde::Serialize;

use crate::tool_panels::ToolPanels;

const MAX_DECODED_BYTES: u64 = 128 * 1024 * 1024;
const INVALID_IMAGE: &str = "Файл повреждён или слишком велик.";

#[derive(Default)]
pub struct DroppedImage(Mutex<Option<PathBuf>>);

impl DroppedImage {
    pub fn remember(&self, paths: &[PathBuf]) {
        *self.0.lock().unwrap() = match paths {
            [path] => Some(path.clone()),
            _ => None,
        };
    }

    pub(crate) fn check(&self, source: &Path) -> Result<(), String> {
        if self.0.lock().unwrap().as_deref() != Some(source) {
            return Err("Перетащите файл заново.".into());
        }
        Ok(())
    }
}

fn format_for(extension: &str) -> Option<ImageFormat> {
    match extension.to_ascii_lowercase().as_str() {
        "png" => Some(ImageFormat::Png),
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "webp" => Some(ImageFormat::WebP),
        "bmp" => Some(ImageFormat::Bmp),
        "ico" => Some(ImageFormat::Ico),
        "gif" => Some(ImageFormat::Gif),
        _ => None,
    }
}

fn extension_for(format: ImageFormat) -> &'static str {
    if format == ImageFormat::Jpeg {
        "jpg"
    } else {
        format.extensions_str()[0]
    }
}

fn open_image(path: &Path) -> Result<(ImageReader<BufReader<File>>, ImageFormat), String> {
    let supported_extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .and_then(format_for);
    if supported_extension.is_none() || !path.is_file() {
        return Err("Нужен файл изображения.".into());
    }

    // Detect the format from the bytes, not just the name, and bound decoded size.
    let mut reader = ImageReader::new(BufReader::new(
        File::open(path).map_err(|_| "Не удалось открыть файл.")?,
    ))
    .with_guessed_format()
    .map_err(|_| "Не удалось прочитать файл.")?;
    let format = reader
        .format()
        .filter(|format| {
            format
                .extensions_str()
                .iter()
                .any(|ext| format_for(ext).is_some())
        })
        .ok_or("Формат не поддерживается.")?;
    reader.limits(image_limits());
    Ok((reader, format))
}

fn image_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(MAX_DECODED_BYTES);
    limits
}

#[tauri::command]
pub async fn inspect_dropped_image(
    source: PathBuf,
    dropped: tauri::State<'_, DroppedImage>,
) -> Result<&'static str, String> {
    dropped.check(&source)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reader, format) = open_image(&source)?;
        let decoder = reader.into_decoder().map_err(|_| INVALID_IMAGE)?;
        if decoder.total_bytes() > MAX_DECODED_BYTES {
            return Err(INVALID_IMAGE.into());
        }
        Ok(extension_for(format))
    })
    .await
    .map_err(|_| "Не удалось прочитать изображение.")?
}

#[tauri::command]
pub async fn convert_dropped_image(
    source: PathBuf,
    target: String,
    dropped: tauri::State<'_, DroppedImage>,
) -> Result<PathBuf, String> {
    dropped.check(&source)?;
    let target = format_for(&target).ok_or("Формат не поддерживается.")?;
    tauri::async_runtime::spawn_blocking(move || convert(&source, target))
        .await
        .map_err(|_| "Не удалось конвертировать изображение.")?
}

fn convert(source: &Path, target: ImageFormat) -> Result<PathBuf, String> {
    let (reader, input) = open_image(source)?;
    if input == target {
        return Err("Выберите другой формат.".into());
    }
    let decoder = reader.into_decoder().map_err(|_| INVALID_IMAGE)?;
    let image = decode_oriented(decoder)?;
    save_image(source, target, image, "")
}

fn decode_oriented(mut decoder: impl ImageDecoder) -> Result<DynamicImage, String> {
    if decoder.total_bytes() > MAX_DECODED_BYTES {
        return Err(INVALID_IMAGE.into());
    }
    let orientation = decoder
        .orientation()
        .map_err(|_| "Не удалось прочитать изображение.")?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| INVALID_IMAGE)?;
    image.apply_orientation(orientation);
    Ok(image)
}

fn save_image(
    source: &Path,
    target: ImageFormat,
    image: DynamicImage,
    suffix: &str,
) -> Result<PathBuf, String> {
    let folder = source.parent().ok_or("Не найдена папка изображения.")?;
    let stem = source
        .file_stem()
        .ok_or("Не удалось прочитать имя файла.")?;
    let mut output = tempfile::NamedTempFile::new_in(folder)
        .map_err(|_| "Не удалось записать файл рядом с оригиналом.")?;
    {
        let mut writer = BufWriter::new(output.as_file_mut());
        encode(image, target, &mut writer).map_err(|_| "Не удалось конвертировать изображение.")?;
        writer.flush().map_err(|_| "Не удалось записать файл.")?;
    }

    for index in 0..10_000 {
        let mut name = OsString::from(stem);
        name.push(suffix);
        if index != 0 {
            name.push(format!(" ({index})"));
        }
        name.push(".");
        name.push(extension_for(target));
        let path = folder.join(name);
        match output.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(error) if error.error.kind() == ErrorKind::AlreadyExists => output = error.file,
            Err(_) => return Err("Не удалось сохранить результат.".into()),
        }
    }
    Err("Не удалось подобрать свободное имя.".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoMetadata {
    name: String,
    format: &'static str,
    width: u32,
    height: u32,
    bytes: u64,
    date: Option<String>,
    camera: Option<String>,
    has_gps: Option<bool>,
    animated: bool,
    shooting: ShootingMetadata,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShootingMetadata {
    iso: Option<u32>,
    exposure_seconds: Option<f64>,
    aperture: Option<f64>,
    focal_length_mm: Option<f64>,
    flash_fired: Option<bool>,
    lens: Option<String>,
    orientation: Option<u32>,
    software: Option<String>,
}

struct PhotoDecoder {
    decoder: Box<dyn ImageDecoder>,
    format: ImageFormat,
    bytes: u64,
    animated: bool,
}

fn photo_decoder(source: &Path) -> Result<PhotoDecoder, String> {
    let bytes = source
        .metadata()
        .map_err(|_| "Не удалось открыть файл.")?
        .len();
    if bytes > MAX_DECODED_BYTES {
        return Err(INVALID_IMAGE.into());
    }
    let (reader, format) = open_image(source)?;
    let (mut decoder, animated): (Box<dyn ImageDecoder>, _) = match format {
        ImageFormat::Jpeg => (
            Box::new(reader.into_decoder().map_err(|_| INVALID_IMAGE)?),
            false,
        ),
        ImageFormat::Png => {
            let decoder = PngDecoder::with_limits(reader.into_inner(), image_limits())
                .map_err(|_| INVALID_IMAGE)?;
            let animated = decoder.is_apng().map_err(|_| INVALID_IMAGE)?;
            (Box::new(decoder), animated)
        }
        ImageFormat::WebP => {
            let decoder = WebPDecoder::new(reader.into_inner()).map_err(|_| INVALID_IMAGE)?;
            let animated = decoder.has_animation();
            (Box::new(decoder), animated)
        }
        _ => return Err("Камера поддерживает JPEG, PNG и WebP.".into()),
    };
    decoder
        .set_limits(image_limits())
        .map_err(|_| INVALID_IMAGE)?;
    if decoder.total_bytes() > MAX_DECODED_BYTES {
        return Err(INVALID_IMAGE.into());
    }
    Ok(PhotoDecoder {
        decoder,
        format,
        bytes,
        animated,
    })
}

fn exif_text(exif: &exif::Exif, tag: Tag) -> Option<String> {
    let Value::Ascii(values) = &exif.get_field(tag, In::PRIMARY)?.value else {
        return None;
    };
    let text: String = String::from_utf8_lossy(values.first()?)
        .trim()
        .chars()
        .filter(|character| !character.is_control())
        .take(128)
        .collect();
    (!text.is_empty()).then_some(text)
}

fn exif_uint(exif: &exif::Exif, tag: Tag) -> Option<u32> {
    exif.get_field(tag, In::PRIMARY)?.value.get_uint(0)
}

fn exif_ratio(exif: &exif::Exif, tag: Tag) -> Option<f64> {
    let Value::Rational(values) = &exif.get_field(tag, In::PRIMARY)?.value else {
        return None;
    };
    let value = values.first()?.to_f64();
    (value.is_finite() && value > 0.0).then_some(value)
}

fn inspect_photo(source: &Path) -> Result<PhotoMetadata, String> {
    let PhotoDecoder {
        mut decoder,
        format,
        bytes,
        animated,
    } = photo_decoder(source)?;
    let (width, height) = decoder.dimensions();
    let mut metadata = PhotoMetadata {
        name: source
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        format: extension_for(format),
        width,
        height,
        bytes,
        date: None,
        camera: None,
        has_gps: None,
        animated,
        shooting: ShootingMetadata::default(),
    };
    match decoder.exif_metadata() {
        Ok(Some(raw)) if raw.len() <= 1024 * 1024 => {
            if let Ok(exif) = ExifReader::new().read_raw(raw) {
                metadata.date = exif_text(&exif, Tag::DateTimeOriginal);
                metadata.camera =
                    exif_text(&exif, Tag::Model).or_else(|| exif_text(&exif, Tag::Make));
                metadata.has_gps = Some(
                    [Tag::GPSLatitude, Tag::GPSLongitude]
                        .iter()
                        .all(|&tag| exif.get_field(tag, In::PRIMARY).is_some()),
                );
                metadata.shooting = ShootingMetadata {
                    iso: exif_uint(&exif, Tag::PhotographicSensitivity)
                        .filter(|value| (1..65535).contains(value))
                        .or_else(|| exif_uint(&exif, Tag::ISOSpeed).filter(|&value| value > 0)),
                    exposure_seconds: exif_ratio(&exif, Tag::ExposureTime),
                    aperture: exif_ratio(&exif, Tag::FNumber),
                    focal_length_mm: exif_ratio(&exif, Tag::FocalLength),
                    flash_fired: exif_uint(&exif, Tag::Flash).map(|value| value & 1 != 0),
                    lens: exif_text(&exif, Tag::LensModel),
                    orientation: exif_uint(&exif, Tag::Orientation)
                        .filter(|value| (1..=8).contains(value)),
                    software: exif_text(&exif, Tag::Software),
                };
            }
        }
        Ok(None) => metadata.has_gps = Some(false),
        _ => {}
    }
    Ok(metadata)
}

fn clean_photo(source: &Path) -> Result<PathBuf, String> {
    let PhotoDecoder {
        decoder, animated, ..
    } = photo_decoder(source)?;
    if animated {
        return Err("Копия без метаданных доступна только для статичных фото.".into());
    }
    // Encode only the oriented pixels; do not copy source EXIF, XMP or comments.
    let image = decode_oriented(decoder)?;
    save_image(source, ImageFormat::Png, image, "_clean")
}

#[tauri::command]
pub async fn inspect_photo_metadata(
    source: PathBuf,
    panels: tauri::State<'_, ToolPanels>,
) -> Result<PhotoMetadata, String> {
    panels.check_photo(&source)?;
    tauri::async_runtime::spawn_blocking(move || inspect_photo(&source))
        .await
        .map_err(|_| "Не удалось прочитать фото.")?
}

#[tauri::command]
pub async fn save_clean_photo(
    source: PathBuf,
    panels: tauri::State<'_, ToolPanels>,
) -> Result<PathBuf, String> {
    panels.check_photo(&source)?;
    tauri::async_runtime::spawn_blocking(move || clean_photo(&source))
        .await
        .map_err(|_| "Не удалось сохранить копию.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use exif::{Field, experimental::Writer};
    use image::{ImageEncoder, Rgba, RgbaImage, codecs::png::PngEncoder};
    use std::io::Cursor;

    #[test]
    fn converts_each_supported_format_in_both_directions() {
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("Нико.png");
        RgbaImage::from_pixel(8, 8, Rgba([255, 170, 64, 128]))
            .save(&source)
            .unwrap();
        let original = std::fs::read(&source).unwrap();

        for format in [
            ImageFormat::Jpeg,
            ImageFormat::WebP,
            ImageFormat::Bmp,
            ImageFormat::Ico,
            ImageFormat::Gif,
        ] {
            let converted = convert(&source, format).unwrap();
            let (reader, detected) = open_image(&converted).unwrap();
            assert_eq!(format, detected);
            assert_eq!(reader.into_dimensions().unwrap(), (8, 8));
            let round_trip = convert(&converted, ImageFormat::Png).unwrap();
            assert_ne!(round_trip, source);
            assert_eq!(image::open(round_trip).unwrap().width(), 8);
        }

        assert_eq!(std::fs::read(source).unwrap(), original);
    }

    #[test]
    fn skips_existing_destination_and_rejects_non_images() {
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("nico.JPEG");
        let collision = folder.path().join("nico.png");
        RgbImage::new(1, 1).save(&source).unwrap();
        std::fs::write(&collision, b"existing").unwrap();

        let converted = convert(&source, ImageFormat::Png).unwrap();
        assert_eq!(converted, folder.path().join("nico (1).png"));
        assert_eq!(std::fs::read(&collision).unwrap(), b"existing");
        assert!(convert(&collision, ImageFormat::Jpeg).is_err());
    }

    #[test]
    fn reads_exif_and_saves_an_oriented_copy_without_touching_original() {
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("photo.png");
        let pixels = RgbaImage::from_fn(2, 3, |x, y| Rgba([40 * x as u8, 60 * y as u8, 128, 255]));

        let fields = [
            (Tag::Model, Value::Ascii(vec![b"TestCam".to_vec()])),
            (Tag::Orientation, Value::Short(vec![6])),
            (
                Tag::DateTimeOriginal,
                Value::Ascii(vec![b"2026:01:02 03:04:05".to_vec()]),
            ),
            (Tag::PhotographicSensitivity, Value::Short(vec![400])),
            (Tag::ExposureTime, Value::Rational(vec![(1, 125).into()])),
            (Tag::FNumber, Value::Rational(vec![(28, 10).into()])),
            (Tag::FocalLength, Value::Rational(vec![(35, 1).into()])),
            (Tag::Flash, Value::Short(vec![0b1001])),
            (Tag::LensModel, Value::Ascii(vec![b"TestLens".to_vec()])),
            (Tag::Software, Value::Ascii(vec![b"TestSoftware".to_vec()])),
        ]
        .map(|(tag, value)| Field {
            tag,
            ifd_num: In::PRIMARY,
            value,
        });
        let mut writer = Writer::new();
        for field in &fields {
            writer.push_field(field);
        }
        let mut exif = Cursor::new(Vec::new());
        writer.write(&mut exif, true).unwrap();
        let mut encoder = PngEncoder::new(File::create(&source).unwrap());
        encoder.set_exif_metadata(exif.into_inner()).unwrap();
        encoder
            .write_image(&pixels, 2, 3, image::ExtendedColorType::Rgba8)
            .unwrap();
        let original = std::fs::read(&source).unwrap();

        let metadata = inspect_photo(&source).unwrap();
        assert_eq!((metadata.width, metadata.height), (2, 3));
        assert_eq!(metadata.format, "png");
        assert_eq!(metadata.bytes, original.len() as u64);
        assert_eq!(metadata.date.as_deref(), Some("2026:01:02 03:04:05"));
        assert_eq!(metadata.camera.as_deref(), Some("TestCam"));
        assert_eq!(metadata.has_gps, Some(false));
        let shooting = metadata.shooting;
        assert_eq!(shooting.iso, Some(400));
        assert_eq!(shooting.exposure_seconds, Some(1.0 / 125.0));
        assert_eq!(shooting.aperture, Some(2.8));
        assert_eq!(shooting.focal_length_mm, Some(35.0));
        assert_eq!(shooting.flash_fired, Some(true));
        assert_eq!(shooting.lens.as_deref(), Some("TestLens"));
        assert_eq!(shooting.orientation, Some(6));
        assert_eq!(shooting.software.as_deref(), Some("TestSoftware"));
        let cleaned = clean_photo(&source).unwrap();
        assert_eq!(cleaned, folder.path().join("photo_clean.png"));
        assert_eq!(
            image::open(&cleaned).unwrap().into_rgba8(),
            image::imageops::rotate90(&pixels)
        );
        assert!(
            photo_decoder(&cleaned)
                .unwrap()
                .decoder
                .exif_metadata()
                .unwrap()
                .is_none()
        );
        let clean_metadata = inspect_photo(&cleaned).unwrap();
        assert_eq!((clean_metadata.width, clean_metadata.height), (3, 2));
        assert!(clean_metadata.shooting.iso.is_none());
        assert_eq!(
            clean_photo(&source).unwrap(),
            folder.path().join("photo_clean (1).png")
        );
        assert_eq!(std::fs::read(source).unwrap(), original);
    }
}

fn encode(
    image: DynamicImage,
    format: ImageFormat,
    writer: &mut BufWriter<&mut File>,
) -> image::ImageResult<()> {
    match format {
        ImageFormat::Jpeg => {
            let rgba = image.into_rgba8();
            let rgb = RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
                let [r, g, b, a] = rgba.get_pixel(x, y).0;
                let a = u16::from(a);
                Rgb([r, g, b]
                    .map(|channel| ((u16::from(channel) * a + 255 * (255 - a) + 127) / 255) as u8))
            });
            JpegEncoder::new_with_quality(writer, 90).encode_image(&rgb)
        }
        ImageFormat::Ico if image.width() > 256 || image.height() > 256 => image
            .resize(256, 256, FilterType::Lanczos3)
            .write_to(writer, format),
        _ => image.write_to(writer, format),
    }
}
