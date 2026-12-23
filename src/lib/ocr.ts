import { parseIngredients, type NutritionFacts } from './analysis';

export interface OCRResult {
  rawText: string;
  ingredients: string[];
  nutrition: NutritionFacts;
  productName: string;
}

// Image preprocessing
async function preprocessImage(imageDataUrl: string): Promise<string> {
  const img = new Image();

  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = reject;
    img.src = imageDataUrl;
  });

  const scale = img.width < 1000 ? 2 : 1;

  const canvas = document.createElement('canvas');
  canvas.width = img.width * scale;
  canvas.height = img.height * scale;

  const ctx = canvas.getContext('2d')!;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const imageData = ctx.getImageData(
    0,
    0,
    canvas.width,
    canvas.height
  );

  const data = imageData.data;

  let min = 255;
  let max = 0;

  const gray = new Uint8ClampedArray(data.length / 4);

  for (let i = 0; i < data.length; i += 4) {
    const g =
      data[i] * 0.299 +
      data[i + 1] * 0.587 +
      data[i + 2] * 0.114;

    gray[i / 4] = g;

    if (g < min) min = g;
    if (g > max) max = g;
  }

  const range = Math.max(max - min, 1);

  for (let i = 0; i < data.length; i += 4) {
    const stretched =
      ((gray[i / 4] - min) / range) * 255;

    data[i] = data[i + 1] = data[i + 2] = stretched;
  }

  ctx.putImageData(imageData, 0, 0);

  return canvas.toDataURL('image/png');
}

// Clean OCR text
function cleanOcrArtifacts(text: string): string {
  return text
    .replace(/-\n/g, '')
    .replace(/\n(?=[a-z])/g, ' ')
    .replace(/[|]/g, 'I');
}

// Extract numerical values
function extractNumber(
  text: string,
  patterns: RegExp[]
): number | undefined {
  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match) {
      const num = parseFloat(match[1]);

      if (!Number.isNaN(num)) {
        return num;
      }
    }
  }

  return undefined;
}

// Extract serving size
function extractServingSize(text: string): string | undefined {
  const match = text.match(
    /serving\s*size[:\s]*([^\n]{1,40})/i
  );

  return match ? match[1].trim() : undefined;
}

// Improved product name extraction
function extractProductName(text: string): string {
  const excludedWords = [
    'nutrition facts',
    'nutrition information',
    'ingredients',
    'serving size',
    'amount per serving',
    'calories',
    'protein',
    'total fat',
    'saturated fat',
    'trans fat',
    'carbohydrate',
    'dietary fiber',
    'sodium',
    'cholesterol',
    'manufactured by',
    'marketed by',
    'distributed by',
    'packed by',
    'best before',
    'expiry date',
    'net weight',
    'net wt',
    'batch number',
    'barcode',
    'storage instructions',
    'allergen information',
    'may contain'
  ];

  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 2);

  const candidates = lines.filter(line => {
    const lower = line.toLowerCase();

    // Ignore common nutrition-label headings
    if (
      excludedWords.some(word => lower.includes(word))
    ) {
      return false;
    }

    // Ignore lines containing mostly symbols
    if (!/[a-zA-Z]{3,}/.test(line)) {
      return false;
    }

    // Ignore strange OCR characters
    if (/[{}[\]$@#$%^&*<>]/.test(line)) {
      return false;
    }

    const letters = (line.match(/[a-zA-Z]/g) || []).length;

    if (letters / line.length < 0.6) {
      return false;
    }

    // Ignore excessively long lines
    if (line.length > 60) {
      return false;
    }

    return true;
  });

  return candidates[0] || 'Product Name Not Detected';
}

// Main OCR function
export async function runOCR(
  imageDataUrl: string
): Promise<OCRResult> {
  const { createWorker, PSM } = await import('tesseract.js');

  const processedImage = await preprocessImage(imageDataUrl);

  let worker;
  let rawText = '';

  try {
    worker = await createWorker('eng');

    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
    });

    const result = await worker.recognize(processedImage);

    rawText = result.data.text || '';

    if (result.data.confidence < 40) {
      console.warn(
        'Low OCR confidence:',
        result.data.confidence
      );
    }
  } catch (err) {
    console.error('OCR failed:', err);

    throw new Error(
      'Could not read the label. Try a clearer photo.'
    );
  } finally {
    await worker?.terminate();
  }

  const lower = rawText.toLowerCase();

  const nutrition: NutritionFacts = {};

  const num = (patterns: RegExp[]) =>
    extractNumber(lower, patterns);

  nutrition.calories = num([
    /calories?\s*[:\s]*(\d+(?:\.\d+)?)/,
    /energy\s*[:\s]*(\d+(?:\.\d+)?)\s*kcal/,
    /(\d+(?:\.\d+)?)\s*kcal/,
    /kcal\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.servingSize = extractServingSize(lower);

  nutrition.protein = num([
    /protein\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /protein\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.fat = num([
    /total\s*fat\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /fat\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /total\s*fat\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.saturatedFat = num([
    /saturat[a-z]*\s*fat\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /saturat[a-z]*\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
  ]);

  nutrition.transFat = num([
    /trans\s*fat\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /trans\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.sugar = num([
    /total\s*sugars?\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /sugars?\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /sugars?\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.addedSugar = num([
    /added\s*sugars?\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /added\s*sugars?\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.sodium = num([
    /sodium\s*[:\s]*(\d+(?:\.\d+)?)\s*mg/,
    /sodium\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.fiber = num([
    /dietary\s*fiber\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /fiber\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /fiber\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.cholesterol = num([
    /cholesterol\s*[:\s]*(\d+(?:\.\d+)?)\s*mg/,
    /cholesterol\s*[:\s]*(\d+(?:\.\d+)?)/,
  ]);

  nutrition.carbs = num([
    /total\s*carbohydrate[s]?\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
    /carbohydrate[s]?\s*[:\s]*(\d+(?:\.\d+)?)\s*g/,
  ]);

  // Extract ingredients
  let ingredients: string[] = [];

  const ingMatch = rawText.match(
    /ingredients?:?\s*([\s\S]*?)(?=\n\s*(nutrition\s*facts|nutrition\s*information|allergen|contains\s*:|may\s*contain|manufactured|distributed|packed\s*by|best\s*before|expiry|net\s*wt|net\s*weight|batch\s*no|barcode|storage)|$)/i
  );

  if (ingMatch) {
    ingredients = parseIngredients(
      cleanOcrArtifacts(ingMatch[1])
    );
  }

  if (ingredients.length === 0) {
    ingredients = parseIngredients(
      cleanOcrArtifacts(rawText)
    );
  }

  return {
    rawText,
    ingredients,
    nutrition,
    productName: extractProductName(rawText),
  };
}
