import { useState, useRef, useEffect } from "react"
import { useNavigate, useParams, useLocation } from "react-router-dom"
import useSellerBackNavigation from "@store/hooks/useSellerBackNavigation"
import { motion, AnimatePresence } from "framer-motion"
import {
  ArrowLeft,
  Trash2,
  Check,
  ChevronDown,
  Edit as EditIcon,
  Plus,
  X,
  Camera,
  ThumbsUp,
  ChevronLeft,
  ChevronRight,
  Loader2,
} from "lucide-react"
import { Switch } from "@store/components/ui/switch"
// Removed getAllProducts and saveProduct - now using menu API
import api from "@store/api"
import { sellerAPI, uploadAPI } from "@store/api"
import { toast } from "sonner"
import { ImageSourcePicker } from "@store/components/ImageSourcePicker"
import { isFlutterBridgeAvailable } from "@store/utils/imageUploadUtils"
import { CHANNELS, isChannelApproved } from "@store/components/seller/channels"
import {
  ProductChannelFields,
  emptyChannelDraft,
  channelDraftFrom,
  channelDraftToPayload,
} from "@store/components/seller/ChannelStockFields"
import VariantMatrixEditor, {
  createVariantDraft,
  toVariantPayload,
} from "@store/components/shared/products/VariantMatrixEditor"
const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}



const getUploadErrorMessage = (error, fileName = "image") => {
  const message =
    error?.response?.data?.message ||
    error?.response?.data?.error ||
    error?.message ||
    "Please try again."
  return `Failed to upload ${fileName}: ${message}`
}

/**
 * The item's variants as the seller menu returns them, in full: attributes,
 * images, SKU, MRP, per-channel stock / low-stock alert / channel switches and
 * the active flag (inactive ones included, so saving does not drop them).
 */
const fullItemVariants = (item = {}) =>
  (Array.isArray(item?.variants) ? item.variants : Array.isArray(item?.variations) ? item.variations : [])
    .filter((v) => String(v?.name || "").trim() && Number(v?.price) > 0)

/** Uploads one product/variant photo for the seller; resolves to its URL. */
const uploadSellerImage = async (file) => {
  let res
  try {
    res = await uploadAPI.uploadMedia(file, { folder: "sellers/products" })
  } catch (folderUploadError) {
    // Fallback: retry without folder in case provider/account rejects custom folder.
    debugWarn(`Retrying upload without folder for ${file?.name}:`, folderUploadError)
    res = await uploadAPI.uploadMedia(file)
  }
  const url = res?.data?.data?.url || res?.data?.url
  if (!url) throw new Error("Failed to get uploaded image URL")
  return url
}

export default function ItemDetailsPage() {
  const navigate = useNavigate()
  const goBack = useSellerBackNavigation()
  const { id } = useParams()
  const location = useLocation()
  const isNewItem = id === "new"
  const groupId = location.state?.groupId
  const defaultCategory = location.state?.category || "Select category"
  const defaultCategoryId = location.state?.categoryId || ""
  const fileInputRef = useRef(null)

  // Initialize state with empty values - will be populated from API
  const [itemData, setItemData] = useState(null) // Store the full item data for saving
  const [itemName, setItemName] = useState("")
  const [category, setCategory] = useState(defaultCategory)
  const [selectedCategoryId, setSelectedCategoryId] = useState(defaultCategoryId)
  const [subCategory, setSubCategory] = useState("")
  const [servesInfo, setServesInfo] = useState("")
  const [itemSizeQuantity, setItemSizeQuantity] = useState("")
  const [itemSizeUnit, setItemSizeUnit] = useState("piece")
  const [itemDescription, setItemDescription] = useState("")
  const [foodType, setFoodType] = useState(null)
  const [basePrice, setBasePrice] = useState("")
  const [otherPrice, setOtherPrice] = useState("")
  const [weightGrams, setWeightGrams] = useState("")
  const [variants, setVariants] = useState([])
  const [preparationTime, setPreparationTime] = useState("")
  const [gst, setGst] = useState("5.0")
  const [isRecommended, setIsRecommended] = useState(false)
  const [isInStock, setIsInStock] = useState(true)
  const [sellerProfile, setSellerProfile] = useState(null)
  const [prodChannels, setProdChannels] = useState(null) // null until known (new item: approved channels)
  const [prodStock, setProdStock] = useState(emptyChannelDraft)
  const [prodThreshold, setProdThreshold] = useState(emptyChannelDraft)
  const [weightPerServing, setWeightPerServing] = useState("")
  const [calorieCount, setCalorieCount] = useState("")
  const [proteinCount, setProteinCount] = useState("")
  const [carbohydrates, setCarbohydrates] = useState("")
  const [fatCount, setFatCount] = useState("")
  const [fibreCount, setFibreCount] = useState("")
  const [allergens, setAllergens] = useState("")
  const [showMoreNutrition, setShowMoreNutrition] = useState(false)
  const [selectedTags, setSelectedTags] = useState([])
  const [images, setImages] = useState([])
  const [imageFiles, setImageFiles] = useState(new Map()) // Track File objects by preview URL
  const [uploadingImages, setUploadingImages] = useState(false)
  const [isPhotoPickerOpen, setIsPhotoPickerOpen] = useState(false)
  const [currentImageIndex, setCurrentImageIndex] = useState(0)
  const [touchStart, setTouchStart] = useState(null)
  const [touchEnd, setTouchEnd] = useState(null)
  const [direction, setDirection] = useState(0)
  const carouselRef = useRef(null)
  const [isCategoryPopupOpen, setIsCategoryPopupOpen] = useState(false)
  const [isServesPopupOpen, setIsServesPopupOpen] = useState(false)
  const [isItemSizePopupOpen, setIsItemSizePopupOpen] = useState(false)
  const [isGstPopupOpen, setIsGstPopupOpen] = useState(false)
  const [isTagsPopupOpen, setIsTagsPopupOpen] = useState(false)
  const [categories, setCategories] = useState([])
  const [loadingCategories, setLoadingCategories] = useState(true)
  const [loadingItem, setLoadingItem] = useState(false)
  const [keyboardInset, setKeyboardInset] = useState(0)

  const maxNameLength = 70
  const maxDescriptionLength = 1000
  const descriptionLength = itemDescription.length
  const minDescriptionLength = 5
  const nameLength = itemName.length
  const currentApprovalStatus = String(itemData?.approvalStatus || "").toLowerCase()
  const currentRejectionReason = String(itemData?.rejectionReason || "").trim()

  useEffect(() => {
    let alive = true
    sellerAPI
      .getCurrentSeller()
      .then((res) => {
        const d = res?.data?.data
        const seller = d?.seller || d?.user || d
        if (!alive) return
        setSellerProfile(seller || null)
        // New item: default to the channels the seller is approved for.
        setProdChannels((prev) =>
          prev ?? {
            quick: seller?.channels?.quick?.status === "approved",
            shop: seller?.channels?.shop?.status === "approved",
          },
        )
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const effectiveProdChannels = prodChannels || { quick: false, shop: false }
  // Variants can only be switched on / stocked in channels the seller is approved for.
  const approvedChannels = CHANNELS.filter((c) => isChannelApproved(sellerProfile, c))

  const populateFormFromItem = (item = {}) => {
    setItemData(item)

    setItemName(item.name || "")
    setCategory(item.category || item.categoryName || defaultCategory)
    setSelectedCategoryId(item.categoryId || "")
    setSubCategory(item.subCategory || item.category || item.categoryName || "Starters")
    setServesInfo(item.servesInfo || "")
    setItemSizeQuantity(item.itemSizeQuantity || "")
    setItemSizeUnit(item.itemSizeUnit || "piece")
    setItemDescription(item.description || "")
    setFoodType(item.foodType === "Veg" || item.foodType === "Non-Veg" ? item.foodType : null)
    const itemVariants = fullItemVariants(item)
    setVariants(itemVariants.map((v) => createVariantDraft(v)))
    setBasePrice(itemVariants.length === 0 ? item.price?.toString() || "" : "")
    setOtherPrice(itemVariants.length === 0 ? item.otherPrice?.toString() || "" : "")
    setPreparationTime(item.preparationTime || "")
    setWeightGrams(item.weightGrams ? String(item.weightGrams) : "")
    setGst(item.gst?.toString() || "5.0")
    setIsRecommended(item.isRecommended || false)
    setIsInStock(item.isAvailable !== false)
    setProdChannels({ quick: item?.channels?.quick !== false, shop: item?.channels?.shop !== false })
    setProdStock(channelDraftFrom(item?.stock))
    setProdThreshold(channelDraftFrom(item?.lowStockThreshold))
    setSelectedTags(item.tags || [])

    const existingImages = Array.isArray(item.images) && item.images.length > 0
      ? item.images.filter(Boolean)
      : (item.image ? [item.image] : [])
    setImages(existingImages)

    setWeightPerServing("")
    setCalorieCount("")
    setProteinCount("")
    setCarbohydrates("")
    setFatCount("")
    setFibreCount("")
    setAllergens("")

    if (item.nutrition && Array.isArray(item.nutrition)) {
      item.nutrition.forEach(nut => {
        if (typeof nut === 'string') {
          if (nut.includes('Weight per serving')) {
            const match = nut.match(/(\d+)\s*grams?/i)
            if (match) setWeightPerServing(match[1])
          } else if (nut.includes('Calorie count')) {
            const match = nut.match(/(\d+)\s*Kcal/i)
            if (match) setCalorieCount(match[1])
          } else if (nut.includes('Protein count')) {
            const match = nut.match(/(\d+)\s*mg/i)
            if (match) setProteinCount(match[1])
          } else if (nut.includes('Carbohydrates')) {
            const match = nut.match(/(\d+)\s*mg/i)
            if (match) setCarbohydrates(match[1])
          } else if (nut.includes('Fat count')) {
            const match = nut.match(/(\d+)\s*mg/i)
            if (match) setFatCount(match[1])
          } else if (nut.includes('Fibre count')) {
            const match = nut.match(/(\d+)\s*mg/i)
            if (match) setFibreCount(match[1])
          }
        }
      })
    }

    if (item.allergies && Array.isArray(item.allergies) && item.allergies.length > 0) {
      setAllergens(item.allergies.join(", "))
    }
  }

  // Fetch item data from menu API when editing
  useEffect(() => {
    const fetchItemData = async () => {
      if (location.state?.item) {
        populateFormFromItem(location.state.item)
      }

      if (!isNewItem && id) {
        try {
          setLoadingItem(true)
          const menuResponse = await sellerAPI.getMenu()
          const menu = menuResponse.data?.data?.menu
          const sections = menu?.sections || []

          // Find the item across all sections
          let foundItem = null
          const searchId = String(id).trim()
          for (const section of sections) {
            // Check items in section
            const item = section.items?.find(i => {
              const itemId = String(i.id || i._id || '').trim()
              return itemId === searchId || itemId === id
            })
            if (item) {
              foundItem = item
              break
            }
            // Check items in subsections
            if (section.subsections) {
              for (const subsection of section.subsections) {
                const subItem = subsection.items?.find(i => {
                  const itemId = String(i.id || i._id || '').trim()
                  return itemId === searchId || itemId === id
                })
                if (subItem) {
                  foundItem = subItem
                  break
                }
              }
              if (foundItem) break
            }
          }

          if (foundItem) {
            populateFormFromItem(foundItem)
          } else {
            toast.error("Item not found")
          }
        } catch (error) {
          debugError('Error fetching item data:', error)
          toast.error("Failed to load item data")
        } finally {
          setLoadingItem(false)
        }
      }
    }

    fetchItemData()
  }, [id, isNewItem, location.state, defaultCategory])

  // Fetch categories from seller-specific API
  useEffect(() => {
    const fetchCategories = async () => {
      try {
        setLoadingCategories(true)
        const response = await sellerAPI.getCategories()
        if (response.data.success && response.data.data.categories) {
          // Format categories for the UI - flat list, no subcategories
          const formattedCategories = response.data.data.categories.map(cat => ({
            id: cat._id || cat.id,
            name: cat.name,
          }))

          debugLog('Formatted seller categories:', formattedCategories)
          setCategories(formattedCategories)
          if (!selectedCategoryId && formattedCategories.length > 0) {
            const preferredName = String(category || defaultCategory || "").trim()
            const matchedByName = formattedCategories.find((cat) => cat.name === preferredName)
            const nextCategory = matchedByName || (isNewItem ? formattedCategories[0] : null)
            if (nextCategory) {
              setSelectedCategoryId(nextCategory.id)
              setCategory(nextCategory.name)
            }
          }
        } else {
          // If no categories exist, show empty array (user can add categories)
          setCategories([])
        }
      } catch (error) {
        debugError('Error fetching seller categories:', error)
        // Show empty array on error - user can add categories
        setCategories([])
      } finally {
        setLoadingCategories(false)
      }
    }

    fetchCategories()
  }, [category, defaultCategory, defaultCategoryId, isNewItem, selectedCategoryId])

  // Keep focused form fields visible above mobile keyboard
  useEffect(() => {
    const ensureFieldVisible = (target) => {
      if (!target) return
      const isFormField = target.matches?.('input, textarea, select, [contenteditable="true"]')
      if (!isFormField) return

      window.setTimeout(() => {
        target.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" })
      }, 120)
    }

    const handleFocusIn = (event) => {
      ensureFieldVisible(event.target)
    }

    document.addEventListener("focusin", handleFocusIn, true)
    return () => {
      document.removeEventListener("focusin", handleFocusIn, true)
    }
  }, [])

  // Track virtual keyboard height and push footer above keyboard
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return

    const updateKeyboardInset = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      setKeyboardInset(inset > 60 ? inset : 0)
    }

    viewport.addEventListener("resize", updateKeyboardInset)
    viewport.addEventListener("scroll", updateKeyboardInset)
    updateKeyboardInset()

    return () => {
      viewport.removeEventListener("resize", updateKeyboardInset)
      viewport.removeEventListener("scroll", updateKeyboardInset)
    }
  }, [])

  // Serves info options
  const servesOptions = [
    "Serves eg. 1-2 people",
    "Serves eg. 2-3 people",
    "Serves eg. 3-4 people",
    "Serves eg. 4-5 people",
    "Serves eg. 5-6 people",
  ]

  // Item size unit options
  const itemSizeUnits = [
    "slices",
    "kg",
    "litre",
    "ml",
    "serves",
    "cms",
    "piece"
  ]

  // Item tags organized by categories
  const itemTagsCategories = [
    {
      category: "Speciality",
      tags: ["Freshly Frosted", "Pre Frosted", "Chef's Special"]
    },
    {
      category: "Spice Level",
      tags: ["Medium Spicy", "Very Spicy"]
    },
    {
      category: "Miscellaneous",
      tags: ["Gluten Free", "Sugar Free", "Jain"]
    },
    {
      category: "Dietary Restrictions",
      tags: ["Vegan"]
    }
  ]

  const MAX_ITEM_IMAGES = 6

  /// Appends to the gallery instead of replacing it.
  ///
  /// This used to keep only the newest file — the carousel, the index state and
  /// the delete-by-index handler were all already written for a list, so the
  /// single-image behaviour was the only thing standing in the way of galleries
  /// here. The first image stays the primary one.
  const handleImageAdd = (files) => {
    const incoming = (Array.isArray(files) ? files : [files]).filter(Boolean)
    if (incoming.length === 0) return

    const room = MAX_ITEM_IMAGES - images.length
    if (room <= 0) {
      toast.error(`You can add up to ${MAX_ITEM_IMAGES} images per item`)
      return
    }
    // Told, not silently truncated: dropping the extras without a word looks
    // like the picker failed.
    if (incoming.length > room) {
      toast.error(`Only ${room} more image${room === 1 ? "" : "s"} can be added`)
    }

    const accepted = incoming.slice(0, room)
    const newImageFilesMap = new Map(imageFiles)
    const previews = accepted.map((file) => {
      const previewUrl = URL.createObjectURL(file)
      newImageFilesMap.set(previewUrl, file)
      return previewUrl
    })

    setImages([...images, ...previews])
    setImageFiles(newImageFilesMap)
    // Jump to the first newly added image so the admin sees what they picked.
    setCurrentImageIndex(images.length)

    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }

  /// Promotes an image to primary — the one used in menus, search and sharing.
  const handleMakePrimary = (index) => {
    if (index <= 0 || index >= images.length) return
    const next = [...images]
    const [picked] = next.splice(index, 1)
    setImages([picked, ...next])
    setCurrentImageIndex(0)
  }

  const handleCameraClick = () => {
    if (isFlutterBridgeAvailable()) {
      setIsPhotoPickerOpen(true)
    } else {
      fileInputRef.current?.click()
    }
  }

  const handleImageDelete = (index) => {
    if (index < 0 || index >= images.length) return

    // Confirm deletion
    if (!window.confirm('Are you sure you want to delete this image?')) {
      return
    }

    const imageToDelete = images[index]
    const newImages = images.filter((_, i) => i !== index)
    const newImageFilesMap = new Map(imageFiles)

    // Remove the file mapping and revoke the blob URL if it's a preview (new upload)
    if (imageToDelete && imageToDelete.startsWith('blob:')) {
      newImageFilesMap.delete(imageToDelete)
      URL.revokeObjectURL(imageToDelete)
      debugLog('Deleted preview image (blob URL):', imageToDelete)
    } else if (imageToDelete && (imageToDelete.startsWith('http://') || imageToDelete.startsWith('https://'))) {
      // For already uploaded images, we need to remove from imageFiles map if it exists
      // Find and remove the file entry if it exists
      for (const [previewUrl, file] of newImageFilesMap.entries()) {
        // This shouldn't happen for HTTP URLs, but just in case
        if (previewUrl === imageToDelete) {
          newImageFilesMap.delete(previewUrl)
          URL.revokeObjectURL(previewUrl)
        }
      }
      debugLog('Deleted uploaded image (HTTP URL):', imageToDelete)
    }

    setImages(newImages)
    setImageFiles(newImageFilesMap)

    // Adjust current image index after deletion
    if (newImages.length === 0) {
      setCurrentImageIndex(0)
    } else if (currentImageIndex >= newImages.length) {
      setCurrentImageIndex(newImages.length - 1)
    } else if (currentImageIndex > index) {
      // If we deleted an image before the current one, no need to change index
      // If we deleted the current one or after, index stays the same (shows next image)
    }

    toast.success('Image deleted successfully')
    debugLog(`Image deleted. Remaining images: ${newImages.length}`)
  }

  // Swipe handlers
  const minSwipeDistance = 50

  const onTouchStart = (e) => {
    setTouchEnd(null)
    setTouchStart(e.targetTouches[0].clientX)
  }

  const onTouchMove = (e) => {
    setTouchEnd(e.targetTouches[0].clientX)
  }

  const onTouchEnd = () => {
    if (!touchStart || !touchEnd) return

    const distance = touchStart - touchEnd
    const isLeftSwipe = distance > minSwipeDistance
    const isRightSwipe = distance < -minSwipeDistance

    if (isLeftSwipe && images.length > 0) {
      setDirection(1)
      setCurrentImageIndex((prev) => (prev + 1) % images.length)
    }
    if (isRightSwipe && images.length > 0) {
      setDirection(-1)
      setCurrentImageIndex((prev) => (prev - 1 + images.length) % images.length)
    }
  }

  const goToNext = () => {
    setDirection(1)
    setCurrentImageIndex((prev) => (prev + 1) % images.length)
  }

  const goToPrevious = () => {
    setDirection(-1)
    setCurrentImageIndex((prev) => (prev - 1 + images.length) % images.length)
  }

  const handleCategorySelect = (catId, subCat) => {
    const selectedCategory = categories.find(c => c.id === catId)
    setSelectedCategoryId(selectedCategory?.id || "")
    setCategory(selectedCategory?.name || "")
    setSubCategory(subCat)
    setIsCategoryPopupOpen(false)
  }

  const handleServesSelect = (option) => {
    setServesInfo(option)
    setIsServesPopupOpen(false)
  }

  const handleItemSizeUnitSelect = (unit) => {
    setItemSizeUnit(unit)
    setIsItemSizePopupOpen(false)
  }

  const handleGstSelect = (gstValue) => {
    setGst(gstValue)
    setIsGstPopupOpen(false)
  }

  const handleTagToggle = (tag) => {
    setSelectedTags(prev =>
      prev.includes(tag)
        ? prev.filter(t => t !== tag)
        : [...prev, tag]
    )
  }

  const handleSave = async () => {
    if (!itemName.trim()) {
      toast.error("Please enter an item name")
      return
    }
    if (isNewItem && images.length === 0) {
      toast.error("Please add at least one image")
      return
    }

    try {
      setUploadingImages(true)

      // Upload new images to Cloudinary
      const uploadedImageUrls = []

      // Separate existing URLs (already uploaded) from new files (blob URLs)
      const existingImageUrls = images.filter(img =>
        typeof img === 'string' &&
        (img.startsWith('http://') || img.startsWith('https://')) &&
        !img.startsWith('blob:')
      )

      debugLog('Images state:', images)
      debugLog('Existing image URLs (already uploaded):', existingImageUrls)
      debugLog('Image files map:', imageFiles)

      // Upload new File objects to Cloudinary (files that are blob URLs)
      const filesToUpload = Array.from(imageFiles.values())
      debugLog('Files to upload:', filesToUpload.length, filesToUpload)

      if (filesToUpload.length > 0) {
        toast.info(`Uploading ${filesToUpload.length} image(s)...`)
        for (let i = 0; i < filesToUpload.length; i++) {
          const file = filesToUpload[i]
          try {
            debugLog(`Uploading image ${i + 1}/${filesToUpload.length}:`, file.name)
            let uploadResponse
            try {
              uploadResponse = await uploadAPI.uploadMedia(file, {
                folder: 'sellers/products'
              })
            } catch (folderUploadError) {
              // Fallback: retry without folder in case provider/account rejects custom folder.
              debugWarn(`Retrying upload without folder for ${file.name}:`, folderUploadError)
              uploadResponse = await uploadAPI.uploadMedia(file)
            }
            const imageUrl = uploadResponse?.data?.data?.url || uploadResponse?.data?.url
            if (imageUrl) {
              uploadedImageUrls.push(imageUrl)
              debugLog(`Successfully uploaded image ${i + 1}:`, imageUrl)
            } else {
              debugError('Upload response:', uploadResponse)
              throw new Error("Failed to get uploaded image URL")
            }
          } catch (uploadError) {
            debugError(`Error uploading image ${i + 1} (${file.name}):`, uploadError)
            toast.error(getUploadErrorMessage(uploadError, file.name))
            setUploadingImages(false)
            return
          }
        }
      }

      // Every photo the seller added, up to the form's limit.
      const allImageUrls = [
        ...existingImageUrls,
        ...uploadedImageUrls
      ].filter((url, index, self) =>
        url &&
        typeof url === 'string' &&
        url.trim() !== '' &&
        self.indexOf(url) === index
      ).slice(0, MAX_ITEM_IMAGES)

      if (isNewItem && allImageUrls.length === 0) {
        toast.error("Please add at least one image")
        setUploadingImages(false)
        return
      }

      // Debug: Log image URLs
      debugLog('=== IMAGE UPLOAD SUMMARY ===')
      debugLog('Existing image URLs:', existingImageUrls.length, existingImageUrls)
      debugLog('Newly uploaded URLs:', uploadedImageUrls.length, uploadedImageUrls)
      debugLog('Total image URLs to save:', allImageUrls.length, allImageUrls)
      debugLog('==========================')

      // Resolve categoryId from fetched categories (so Product stores categoryId efficiently).
      const matchedCategory = Array.isArray(categories)
        ? categories.find((c) => String(c?.id || "") === String(selectedCategoryId || ""))
        : null
      const categoryId = matchedCategory?.id || matchedCategory?._id || null
      const categoryName = matchedCategory?.name || category || ""

      if (!categoryId) {
        toast.error("Please select an approved category first")
        setIsCategoryPopupOpen(true)
        setUploadingImages(false)
        return
      }

      const [variantError, variantPayload] = toVariantPayload(variants)
      if (variantError) {
        toast.error(variantError)
        setUploadingImages(false)
        return
      }

      if (!CHANNELS.some((c) => effectiveProdChannels[c])) {
        toast.error("Turn on at least one sales channel (Quick or Shop)")
        setUploadingImages(false)
        return
      }

      const hasVariants = variantPayload.length > 0
      const parsedBasePrice = Number(basePrice)
      if (!hasVariants && (!Number.isFinite(parsedBasePrice) || parsedBasePrice < 0)) {
        toast.error("Please enter a valid base price")
        setUploadingImages(false)
        return
      }

      const parsedOtherPrice = Number(otherPrice) || 0
      if (
        !hasVariants &&
        Number.isFinite(parsedOtherPrice) &&
        parsedOtherPrice > 0 &&
        parsedOtherPrice <= parsedBasePrice
      ) {
        toast.error("Other platform price should be greater than your selling price")
        setUploadingImages(false)
        return
      }

      // Create/update Product in DB (single call per explicit Save; no autosave spam)
      let itemId
      if (isNewItem) {
        const createRes = await sellerAPI.createProduct({
          name: itemName.trim(),
          description: itemDescription.trim(),
          price: hasVariants ? undefined : parsedBasePrice,
          otherPrice: hasVariants ? 0 : parsedOtherPrice,
          weightGrams: weightGrams ? Number(weightGrams) : null,
          variants: variantPayload,
          channels: { quick: effectiveProdChannels.quick, shop: effectiveProdChannels.shop },
          stock: channelDraftToPayload(prodStock),
          lowStockThreshold: channelDraftToPayload(prodThreshold),
          image: allImageUrls.length > 0 ? allImageUrls[0] : "",
          // The full gallery, primary first. `image` stays as [0] so callers
          // that only read a single image are unaffected.
          images: allImageUrls,
          foodType: foodType,
          isAvailable: isInStock,
          preparationTime: preparationTime || "",
          categoryId: categoryId || undefined,
          categoryName,
          isRecommended,
        })
        const created = createRes?.data?.data?.product || createRes?.data?.product
        itemId = String(created?._id || created?.id || "")
        if (!itemId) {
          throw new Error("Failed to create item in database")
        }
      } else {
        itemId = String(itemData?.id || id || "")
        if (!itemId) {
          throw new Error("Invalid item id")
        }
        await sellerAPI.updateProduct(itemId, {
          name: itemName.trim(),
          description: itemDescription.trim(),
          price: hasVariants ? undefined : parsedBasePrice,
          otherPrice: hasVariants ? 0 : parsedOtherPrice,
          weightGrams: weightGrams ? Number(weightGrams) : null,
          variants: variantPayload,
          channels: { quick: effectiveProdChannels.quick, shop: effectiveProdChannels.shop },
          stock: channelDraftToPayload(prodStock),
          lowStockThreshold: channelDraftToPayload(prodThreshold),
          image: allImageUrls.length > 0 ? allImageUrls[0] : "",
          // The full gallery, primary first. `image` stays as [0] so callers
          // that only read a single image are unaffected.
          images: allImageUrls,
          foodType: foodType,
          isAvailable: isInStock,
          preparationTime: preparationTime || "",
          categoryId: categoryId || undefined,
          categoryName,
          isRecommended,
        })
      }


      const imageCount = allImageUrls.length
      toast.success(
        isNewItem
          ? `Item created successfully with ${imageCount} image(s)`
          : `Item updated and sent for approval again with ${imageCount} image(s)`
      )
      await new Promise((resolve) => setTimeout(resolve, 200))
      navigate("/seller/inventory", { replace: true })
      window.dispatchEvent(new CustomEvent('productsChanged'))
    } catch (error) {
      debugError('Error saving menu:', error)
      if (error.code === 'ERR_NETWORK') {
        toast.error('Network error. Please check if backend server is running and try again.')
      } else {
        toast.error(error.response?.data?.message || error.message || "Failed to save item. Please try again.")
      }
    } finally {
      setUploadingImages(false)
    }
  }

  const handleDelete = () => {
    // Delete logic here
    debugLog("Deleting item:", id)
    goBack()
  }

  return (
    <div className="h-screen bg-white flex flex-col overflow-hidden md:h-full md:bg-slate-50">
      <style>{`
        [data-slot="switch"][data-state="checked"] {
          background-color: #16a34a !important;
        }
        [data-slot="switch-thumb"][data-state="checked"] {
          background-color: #ffffff !important;
        }
      `}</style>
      {/* Header */}
      <div className="sticky top-0 z-40 bg-white border-b border-gray-200 flex-shrink-0 md:border-slate-200">
        <div className="px-4 py-3 flex items-center gap-3 md:max-w-6xl md:mx-auto md:px-6 md:py-4">
          <button
            onClick={goBack}
            className="p-1 rounded-full hover:bg-gray-100"
          >
            <ArrowLeft className="w-5 h-5 text-gray-700" />
          </button>
          <div>
            <h1 className="text-xl font-bold text-gray-900 md:text-2xl">
              {isNewItem ? "Add product" : "Edit product"}
            </h1>
            <p className="hidden md:block text-sm text-slate-500 mt-0.5">
              Photos, pricing, and availability in one place
            </p>
          </div>
        </div>
      </div>


      {/* Content */}
      <div className="flex-1 overflow-y-auto md:py-6 md:min-h-0" style={{ paddingBottom: `${96 + keyboardInset}px` }}>
        <div className="md:max-w-6xl md:mx-auto md:px-6 md:grid md:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] md:gap-8 md:items-start">
        <div className="md:sticky md:top-6">
        {!isNewItem && currentApprovalStatus === "rejected" && currentRejectionReason ? (
          <div className="px-4 pt-4 md:px-0 md:mb-4">
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3">
              <p className="text-sm font-semibold text-red-700">Approval rejected</p>
              <p className="mt-1 text-sm leading-5 text-red-600">Reason: {currentRejectionReason}</p>
              <p className="mt-2 text-xs font-medium uppercase tracking-[0.18em] text-red-500">
                Update the product and save to send it for approval again
              </p>
            </div>
          </div>
        ) : null}

        {/* Image Carousel */}
        <div className="relative bg-white md:rounded-2xl md:border md:border-slate-200 md:shadow-sm md:overflow-hidden">
          {images.length > 0 ? (
            <div className="relative w-full h-80 md:h-72 overflow-hidden bg-gray-100">
              {/* Image container with swipe support */}
              <div
                ref={carouselRef}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
                className="relative w-full h-full"
              >
                <AnimatePresence mode="wait" custom={direction}>
                  <motion.div
                    key={currentImageIndex}
                    custom={direction}
                    initial={{ opacity: 0, x: direction > 0 ? 300 : -300 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: direction > 0 ? -300 : 300 }}
                    transition={{ duration: 0.3, ease: "easeInOut" }}
                    className="absolute inset-0"
                  >
                    {images[currentImageIndex] ? (
                      <img
                        src={images[currentImageIndex]}
                        alt={`${itemName} - Image ${currentImageIndex + 1}`}
                        className="w-full h-full object-cover"
                      />
                    ) : null}
                  </motion.div>
                </AnimatePresence>

                {/* Navigation arrows */}
                {images.length > 1 && (
                  <>
                    <button
                      onClick={goToPrevious}
                      className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/90 backdrop-blur-sm rounded-full flex items-center justify-center shadow-lg hover:bg-white transition-all z-10"
                    >
                      <ChevronLeft className="w-5 h-5 text-gray-900" />
                    </button>
                    <button
                      onClick={goToNext}
                      className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/90 backdrop-blur-sm rounded-full flex items-center justify-center shadow-lg hover:bg-white transition-all z-10"
                    >
                      <ChevronRight className="w-5 h-5 text-gray-900" />
                    </button>
                  </>
                )}

                {/* Delete image button */}
                <button
                  onClick={() => handleImageDelete(currentImageIndex)}
                  className="absolute top-4 right-4 w-10 h-10 bg-white/90 backdrop-blur-sm rounded-full flex items-center justify-center shadow-lg hover:bg-white transition-all z-10"
                >
                  <Trash2 className="w-5 h-5 text-gray-900" />
                </button>

                {/* Image counter */}
                {images.length > 1 && (
                  <div className="absolute top-4 left-4 bg-black/60 backdrop-blur-sm px-3 py-1.5 rounded-full z-10">
                    <span className="text-white text-xs font-medium">
                      {currentImageIndex + 1} / {images.length}
                    </span>
                  </div>
                )}

                {/* Which image leads everywhere else in the app. Shown as a
                    badge on the first image, and as an action on any other, so
                    the choice is visible rather than implied by ordering. */}
                {images.length > 1 && (
                  currentImageIndex === 0 ? (
                    <div className="absolute bottom-4 left-4 bg-emerald-600 px-3 py-1.5 rounded-full z-10 shadow-lg">
                      <span className="text-white text-xs font-semibold">Primary</span>
                    </div>
                  ) : (
                    <button
                      onClick={() => handleMakePrimary(currentImageIndex)}
                      className="absolute bottom-4 left-4 bg-white/90 backdrop-blur-sm px-3 py-1.5 rounded-full z-10 shadow-lg hover:bg-white transition-all"
                    >
                      <span className="text-gray-900 text-xs font-semibold">Make primary</span>
                    </button>
                  )
                )}
              </div>

              {/* Carousel dots */}
              {images.length > 1 && (
                <div className="flex items-center justify-center gap-2 py-4 bg-white">
                  {images.map((_, index) => (
                    <button
                      key={index}
                      onClick={() => {
                        setDirection(index > currentImageIndex ? 1 : -1)
                        setCurrentImageIndex(index)
                      }}
                      className={`transition-all duration-300 rounded-full ${index === currentImageIndex
                        ? "w-8 h-2 bg-gray-900"
                        : "w-2 h-2 bg-gray-300 hover:bg-gray-400"
                        }`}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="relative w-full h-80 md:h-72 bg-gradient-to-br from-gray-100 to-gray-200 flex items-center justify-center">
              <div className="text-center">
                <div className="w-20 h-20 bg-white/80 rounded-full flex items-center justify-center mx-auto mb-3 shadow-lg">
                  <Camera className="w-10 h-10 text-gray-400" />
                </div>
                <p className="text-sm font-medium text-gray-600">No images added yet</p>
                <p className="text-xs text-gray-500 mt-1">Tap below to add photos — you can select several at once</p>
              </div>
            </div>
          )}

          {/* Add image button - redesigned */}
          <div className="px-4 py-4 bg-white border-t border-gray-100 md:px-5 md:py-5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => handleImageAdd(Array.from(e.target.files || []))}
              className="hidden"
            />
            <button
              onClick={handleCameraClick}
              className="w-full flex items-center justify-center gap-2.5 px-6 py-3.5 bg-gradient-to-r from-gray-900 to-gray-800 text-white rounded-xl text-sm font-semibold cursor-pointer hover:from-gray-800 hover:to-gray-700 transition-all shadow-md hover:shadow-lg active:scale-95"
            >
              <div className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center">
                <Plus className="w-4 h-4" />
              </div>
              <span>Add Image</span>
            </button>
          </div>
        </div>
        </div>

        {/* Form Fields */}
        <div className="p-4 space-y-3 md:p-0 md:space-y-5">
          <div className="md:bg-white md:rounded-2xl md:border md:border-slate-200 md:shadow-sm md:p-6 md:space-y-5">
          {/* Category Selector */}
          <div>
            <label className="block text-sm font-medium text-gray-900 mb-2">
              Category
            </label>
            <button
              onClick={() => setIsCategoryPopupOpen(true)}
              className="w-full px-4 py-3 border border-gray-300 rounded-lg text-left flex items-center justify-between bg-white hover:bg-gray-50 transition-colors md:rounded-xl"
            >
              <span className="text-sm text-gray-900">
                {category || "Select category"}
              </span>
              <ChevronDown className="w-5 h-5 text-gray-500" />
            </button>
          </div>

          {/* Item Name */}
          <div>
            <label className="block text-sm font-medium text-gray-900 mb-2">
              Item name
            </label>
            <div className="relative">
              <input
                type="text"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                maxLength={maxNameLength}
                className="w-full px-4 py-3 pr-12 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="Enter item name"
              />
              <button className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-gray-100">
                <EditIcon className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <div className="text-right mt-1">
              <span className="text-xs text-gray-500">
                {nameLength} / {maxNameLength}
              </span>
            </div>
          </div>


          {/* Item Description */}
          <div>
            <label className="block text-sm font-medium text-gray-900 mb-2">
              Item description
            </label>
            <div className="relative">
              <textarea
                value={itemDescription}
                onChange={(e) => setItemDescription(e.target.value)}
                maxLength={maxDescriptionLength}
                rows={4}
                placeholder="Eg: Yummy veg paneer burger with a soft patty, veggies, cheese, and special sauce"
                className="w-full px-4 py-3 pr-12 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none"
              />
              <button className="absolute right-3 top-3 p-1 rounded-full hover:bg-gray-100">
                <EditIcon className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <div className="flex items-center justify-between mt-1">
              <span className={`text-xs ${descriptionLength < minDescriptionLength ? "text-red-500" : "text-gray-500"}`}>
                {descriptionLength < minDescriptionLength ? "Min 5 characters required" : ""}
              </span>
              <span className="text-xs text-gray-500">
                {descriptionLength} / {maxDescriptionLength}
              </span>
            </div>
          </div>

          {/* Packed weight, for courier charges */}
          <div>
            <label htmlFor="item-weight" className="block text-sm font-medium text-gray-900 mb-2">Packed weight (grams)</label>
            <input
              id="item-weight"
              type="text"
              inputMode="numeric"
              value={weightGrams}
              onChange={(e) => setWeightGrams(e.target.value.replace(/\D/g, "").slice(0, 5))}
              placeholder="500"
              className="w-full px-4 py-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
            <p className="mt-1 text-xs text-gray-500">One unit with packing. Couriers charge by weight; left empty, 500 g is used.</p>
          </div>

          {/* Item Price */}
          <div>
            <label className="block text-sm font-medium text-gray-900 mb-2">
              Item price
            </label>
            <div className="space-y-3">
              {variants.length === 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="relative">
                    <label className="block text-xs text-gray-600 mb-1">Base price</label>
                    <div className="relative">
                      <input
                        type="text"
                        value={basePrice}
                        onChange={(e) => {
                          const value = e.target.value.replace(/[\u20B9\s,]/g, '').replace(/[^0-9.]/g, '')
                          const parts = value.split('.')
                          const cleanedValue = parts.length > 2
                            ? parts[0] + '.' + parts.slice(1).join('')
                            : value
                          setBasePrice(cleanedValue)
                        }}
                        onFocus={(e) => {
                          if (e.target.value.startsWith('\u20B9')) {
                            e.target.value = e.target.value.replace(/[\u20B9\s]+/g, '')
                          }
                        }}
                        placeholder="Enter price"
                        className="w-full pl-8 pr-12 py-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      />
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-600">{"\u20B9"}</span>
                      <button className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-gray-100">
                        <EditIcon className="w-4 h-4 text-gray-500" />
                      </button>
                    </div>
                  </div>
                  <div className="relative">
                    <label className="block text-xs text-gray-600 mb-1">Other platform price (Optional)</label>
                    <div className="relative">
                      <input
                        type="text"
                        value={otherPrice}
                        onChange={(e) => {
                          const value = e.target.value.replace(/[\u20B9\s,]/g, '').replace(/[^0-9.]/g, '')
                          const parts = value.split('.')
                          const cleanedValue = parts.length > 2
                            ? parts[0] + '.' + parts.slice(1).join('')
                            : value
                          setOtherPrice(cleanedValue)
                        }}
                        placeholder="Price on other apps"
                        className="w-full pl-8 pr-3 py-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      />
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-600">{"\u20B9"}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-gray-500">
                      Shown with a strikethrough next to your selling price when higher.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-orange-100 bg-orange-50 px-3 py-2 text-sm text-orange-700">
                  Customers will see the lowest variant price first.
                </div>
              )}

              <ProductChannelFields
                seller={sellerProfile}
                channels={effectiveProdChannels}
                onChannels={setProdChannels}
                stock={prodStock}
                onStock={setProdStock}
                threshold={prodThreshold}
                onThreshold={setProdThreshold}
              />

              {/* Variants: options from the category's attribute set, one row per
                  combination with its own price, stock per channel and photos. */}
              <div className="rounded-xl border border-gray-200 bg-white p-3 md:p-4">
                <VariantMatrixEditor
                  categoryId={selectedCategoryId}
                  variants={variants}
                  onChange={setVariants}
                  productChannels={effectiveProdChannels}
                  approvedChannels={approvedChannels}
                  uploadImage={uploadSellerImage}
                  showOtherPrice
                />
              </div>

              {/* Preparation Time */}
              <div className="relative">
                <label className="block text-xs text-gray-600 mb-1">Preparation Time</label>
                <div className="relative">
                  <select
                    value={preparationTime}
                    onChange={(e) => setPreparationTime(e.target.value)}
                    className="w-full pl-4 pr-10 py-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent appearance-none"
                  >
                    <option value="">Select timing</option>
                    <option value="10-20 mins">10-20 mins</option>
                    <option value="20-25 mins">20-25 mins</option>
                    <option value="25-35 mins">25-35 mins</option>
                    <option value="35-45 mins">35-45 mins</option>
                  </select>
                  <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-500 pointer-events-none" />
                </div>
              </div>
              {/* <div>
                <label className="block text-xs text-gray-600 mb-1">GST</label>
                <button
                  onClick={() => setIsGstPopupOpen(true)}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg text-left flex items-center justify-between bg-white hover:bg-gray-50 transition-colors"
                >
                  <span className="text-sm text-gray-900">GST {gst}%</span>
                  <ChevronDown className="w-5 h-5 text-gray-500" />
                </button>
              </div> */}
            </div>

          </div>

          {/* Recommend and In Stock */}
          <div className="flex items-center justify-between py-3 border-t border-gray-200 md:pt-5 md:mt-1">
            <button
              onClick={() => setIsRecommended(!isRecommended)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${isRecommended
                ? "bg-blue-100 text-blue-700"
                : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                }`}
            >
              <ThumbsUp className="w-4 h-4" />
              <span>Recommend</span>
            </button>
            <div className="flex items-center gap-2">
              <Switch
                checked={isInStock}
                onCheckedChange={setIsInStock}
                className="data-[state=unchecked]:bg-gray-300"
              />
              <span className="text-sm text-gray-700">In stock</span>
            </div>
          </div>


          </div>
        </div>
        </div>
      </div>

      {/* Category Selection Popup */}
      <AnimatePresence>
        {isCategoryPopupOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsCategoryPopupOpen(false)}
              className="fixed inset-0 bg-black/50 z-50"
            />
            {/* Mobile bottom sheet */}
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 300 }}
              className="fixed bottom-0 left-0 right-0 bg-white rounded-t-2xl shadow-2xl z-50 max-h-[85vh] flex flex-col md:hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-4 border-b border-gray-200">
                <h2 className="text-lg font-bold text-gray-900">Select category</h2>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setIsCategoryPopupOpen(false)
                      navigate('/seller/menu-categories')
                    }}
                    className="p-2 rounded-lg bg-black text-white hover:bg-gray-800 transition-colors flex items-center gap-1.5"
                    title="Add Category"
                  >
                    <Plus className="w-4 h-4" />
                    <span className="text-sm font-medium">Add</span>
                  </button>
                  <button
                    onClick={() => setIsCategoryPopupOpen(false)}
                    className="p-1 rounded-full hover:bg-gray-100"
                  >
                    <X className="w-5 h-5 text-gray-600" />
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-2">
                {loadingCategories ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="w-6 h-6 animate-spin text-gray-600" />
                  </div>
                ) : categories.length === 0 ? (
                  <div className="text-center py-12 space-y-4">
                    <p className="text-sm text-gray-500">No categories available</p>
                    <button
                      onClick={() => {
                        setIsCategoryPopupOpen(false)
                        navigate('/seller/menu-categories')
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-black text-white rounded-lg font-semibold hover:bg-gray-800 transition-colors"
                    >
                      <Plus className="w-5 h-5" />
                      Add Category
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {categories.map((cat) => (
                      <button
                        key={cat.id}
                        onClick={() => handleCategorySelect(cat.id, cat.name)}
                        className={`w-full rounded-lg px-4 py-3 text-left transition-colors ${String(selectedCategoryId || "") === String(cat.id)
                          ? "bg-gray-900 text-white"
                          : "bg-gray-50 text-gray-900 hover:bg-gray-100"
                          }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-sm font-medium">{cat.name}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>

            {/* Desktop centered dialog */}
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              transition={{ duration: 0.2 }}
              className="hidden md:flex fixed inset-0 z-50 items-center justify-center p-6"
              onClick={() => setIsCategoryPopupOpen(false)}
            >
              <div
                className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[80vh] flex flex-col overflow-hidden border border-slate-200"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
                  <h2 className="text-lg font-bold text-gray-900">Select category</h2>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        setIsCategoryPopupOpen(false)
                        navigate('/seller/menu-categories')
                      }}
                      className="p-2 rounded-lg bg-black text-white hover:bg-gray-800 transition-colors flex items-center gap-1.5"
                      title="Add Category"
                    >
                      <Plus className="w-4 h-4" />
                      <span className="text-sm font-medium">Add</span>
                    </button>
                    <button
                      onClick={() => setIsCategoryPopupOpen(false)}
                      className="p-1 rounded-full hover:bg-gray-100"
                    >
                      <X className="w-5 h-5 text-gray-600" />
                    </button>
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-3">
                  {loadingCategories ? (
                    <div className="flex items-center justify-center py-12">
                      <Loader2 className="w-6 h-6 animate-spin text-gray-600" />
                    </div>
                  ) : categories.length === 0 ? (
                    <div className="text-center py-12 space-y-4">
                      <p className="text-sm text-gray-500">No categories available</p>
                      <button
                        onClick={() => {
                          setIsCategoryPopupOpen(false)
                          navigate('/seller/menu-categories')
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-black text-white rounded-lg font-semibold hover:bg-gray-800 transition-colors"
                      >
                        <Plus className="w-5 h-5" />
                        Add Category
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {categories.map((cat) => (
                        <button
                          key={`desktop-${cat.id}`}
                          onClick={() => handleCategorySelect(cat.id, cat.name)}
                          className={`w-full rounded-xl px-4 py-3 text-left transition-colors ${String(selectedCategoryId || "") === String(cat.id)
                            ? "bg-gray-900 text-white"
                            : "bg-slate-50 text-gray-900 hover:bg-slate-100"
                            }`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-sm font-medium">{cat.name}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>


      {/* GST Popup */}
      {/* <AnimatePresence>
        {isGstPopupOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsGstPopupOpen(false)}
              className="fixed inset-0 bg-black/50 z-50"
            />
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 300 }}
              className="fixed bottom-0 left-0 right-0 bg-white rounded-t-2xl shadow-2xl z-50 max-h-[60vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-4 border-b border-gray-200">
                <h2 className="text-lg font-bold text-gray-900">Select GST</h2>
                <button
                  onClick={() => setIsGstPopupOpen(false)}
                  className="p-1 rounded-full hover:bg-gray-100"
                >
                  <X className="w-5 h-5 text-gray-600"
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-4 py-4">
                <div className="space-y-2">
                  {gstOptions.map((gstValue) => (
                    <button
                      key={gstValue}
                      onClick={() => handleGstSelect(gstValue)}
                      className={`w-full text-left px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                        gst === gstValue
                          ? "bg-gray-900 text-white"
                          : "bg-gray-50 text-gray-900 hover:bg-gray-100"
                      }`}
                    >
                      {gstValue}
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence> */}


      {/* Bottom Sticky Buttons */}
      <div
        className="fixed left-0 right-0 bg-white border-t border-gray-200 z-40 md:left-64 md:bg-white/95 md:backdrop-blur md:border-slate-200"
        style={{ bottom: `${keyboardInset}px` }}
      >
        <div className={`flex gap-3 px-4 py-4 md:max-w-6xl md:mx-auto md:px-6 ${isNewItem ? 'justify-end' : ''}`}>
          {!isNewItem && (
            <button
              onClick={handleDelete}
              className="flex-1 py-3 px-4 border border-black rounded-lg text-sm font-semibold text-black bg-white hover:bg-gray-50 transition-colors md:flex-none md:min-w-[140px]"
            >
              Delete
            </button>
          )}
          <button
            onClick={handleSave}
            disabled={uploadingImages}
            className={`${isNewItem ? 'w-full' : 'flex-1'} py-3 px-4 rounded-lg text-sm font-semibold transition-colors flex items-center justify-center gap-2 md:w-auto md:flex-none md:min-w-[220px] ${!uploadingImages
              ? "bg-black text-white hover:bg-black"
              : "bg-gray-300 text-gray-500 cursor-not-allowed"
              }`}
          >
            {uploadingImages ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Uploading...</span>
              </>
            ) : (
              "Save"
            )}
          </button>
        </div>
      </div>
      {/* Photo Picker */}
      <ImageSourcePicker
        isOpen={isPhotoPickerOpen}
        onClose={() => setIsPhotoPickerOpen(false)}
        onFileSelect={handleImageAdd}
        title="Item Image"
        description="Choose how to upload your item image"
        fileNamePrefix="item-photo"
        galleryInputRef={fileInputRef}
      />
    </div>
  )
}
